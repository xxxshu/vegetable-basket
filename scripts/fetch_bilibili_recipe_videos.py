#!/usr/bin/env python3
"""
为「缺封面 / 缺 B 站视频做法」的菜谱，搜索 B 站并按综合热度选出最佳视频。

流程：
  1. 读取 catalog/index.json，筛出 cover 为空或 videoBv 为空且需要补的菜谱；
  2. 用「菜名 + 做法」请求 B 站官方搜索接口，order=click（最多播放）；
  3. 对搜索结果前 N 条再查 view 详情，补 play/like/favorite；
  4. 热度分 = play×0.3 + like×0.5 + favorite×1.0，优先选标题相关的候选；
  5. 下载选中视频封面（仅缺封面时），生成 bilibili-search-bindings.json，构建脚本写入 catalog。

依赖：Python 3 标准库 + Pillow（封面压缩）。用法：
  python scripts/fetch_bilibili_recipe_videos.py --dry-run --limit 5
  python scripts/fetch_bilibili_recipe_videos.py
"""

from __future__ import annotations

import argparse
import html
import http.client
import http.cookiejar
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# 复用封面脚本的下载、标题匹配与 B 站请求头
from fetch_bilibili_covers import (
    HEADERS,
    UA,
    download_cover,
    is_safe_title_match,
    normalize_title,
    title_variants,
)

ROOT = Path(__file__).resolve().parents[1]
INDEX_PATH = ROOT / "server" / "db" / "data" / "catalog" / "index.json"
BINDINGS_PATH = ROOT / "scripts" / "data" / "bilibili-search-bindings.json"
SEARCH_CACHE_PATH = ROOT / "scripts" / ".cache" / "bilibili-search-cache.json"
REPORT_PATH = ROOT / "scripts" / ".cache" / "bilibili-search-report.json"
SEARCH_API = "https://api.bilibili.com/x/web-interface/search/type"
VIEW_API = "https://api.bilibili.com/x/web-interface/view"
HOME_URL = "https://www.bilibili.com/"
FINGER_URL = "https://api.bilibili.com/x/frontend/finger/spi"
TOP_CANDIDATES = 5
# 过于宽泛的配料不能用来判断视频相关性（例如「蛋」不能证明是蛏抱蛋）
GENERIC_INGREDIENTS = {
    "鸡蛋",
    "蛋",
    "洋葱",
    "葱",
    "大葱",
    "姜",
    "蒜",
    "油",
    "盐",
    "糖",
    "水",
    "淀粉",
    "生抽",
    "老抽",
    "料酒",
    "胡椒",
    "胡椒粉",
    "鸡精",
    "味精",
    "蚝油",
    "醋",
    "辣椒",
    "花椒",
    "八角",
    "桂皮",
    "香叶",
    "芝麻",
    "白糖",
    "冰糖",
}


def ingredient_core(name: str) -> str:
    """食材名去状态/部位前缀，得到可用于视频标题匹配的核心词。"""
    text = normalize_title(name)
    text = re.sub(r"^(老|嫩|新鲜|冷冻|解冻|去皮|去骨|去壳|带皮|熟|生|干|鲜)", "", text)
    return text


def ingredient_variants(name: str) -> list[str]:
    """主料核心词变体：黑鳕鱼→鳕鱼、鸡翅中→鸡翅、老豆腐→豆腐。"""
    core = ingredient_core(name)
    variants = {core}
    for prefix in ("黑", "青", "红", "黄", "白", "大", "小", "猪", "牛", "鸡", "鸭"):
        if core.startswith(prefix) and len(core) > len(prefix) + 1:
            variants.add(core[len(prefix):])
    for suffix in ("中", "腿", "翅", "肉", "片", "丝", "块", "丁", "末"):
        if core.endswith(suffix) and len(core) > len(suffix) + 1:
            variants.add(core[: -len(suffix)])
    return [item for item in variants if len(item) >= 2]


def ingredient_matches(main_ingredients: list[str], video_title: str) -> list[str]:
    """返回视频标题里出现的主料核心词（过滤鸡蛋/葱姜蒜等泛称）。"""
    video_title_norm = normalize_title(video_title)
    hits = []
    raws = []
    for item in main_ingredients or []:
        # mainIngredients 里可能有「香芹/芹菜」「番茄、土豆」这种合并写法，需要拆开
        raws.extend(part for part in re.split(r"[/、,，;；]", str(item)) if part.strip())
    for name in raws:
        variants = ingredient_variants(name)
        if not variants or all(item in GENERIC_INGREDIENTS for item in variants):
            continue
        for core in variants:
            if core not in GENERIC_INGREDIENTS and core in video_title_norm:
                if core not in hits:
                    hits.append(core)
                break
    return hits


def relevance_of(recipe_title: str, main_ingredients: list[str], video_title: str) -> str:
    """
    判断候选视频是否适合该菜谱：
    - 菜名能对上 → title；
    - 否则要求视频标题至少命中 2 个具体主料 → ingredients；
    - 都不满足视为不相关，宁可跳过也不随便配视频。
    """
    if is_safe_title_match(recipe_title, video_title):
        return "title"
    hits = ingredient_matches(main_ingredients, video_title)
    if len(hits) >= 2:
        return "ingredients:" + "/".join(hits)
    # 只命中一个主料时不再兜底：搜索结果里很容易出现同食材但不同菜的视频
    return ""


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def save_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def clean_html_title(title: str) -> str:
    """B 站搜索结果标题带 <em class=keyword> 高亮标签，清掉后展示/匹配。"""
    return re.sub(r"<[^>]+>", "", html.unescape(str(title or ""))).strip()


def set_cookie(jar: http.cookiejar.CookieJar, name: str, value: str) -> None:
    """给 urllib 的 CookieJar 添加 B 站风控需要的 cookie。"""
    jar.set_cookie(
        http.cookiejar.Cookie(
            0, name, value, None, False, ".bilibili.com", True, True, "/", True,
            False, None, False, None, None, {},
        )
    )


def create_opener() -> urllib.request.OpenerDirector:
    """
    初始化带 cookie 的 opener：
    - 先访问 B 站首页拿 buvid3/b_nut；
    - 再取 finger/spi 的 b_3/b_4 补 buvid3/buvid4，否则搜索接口容易 412。
    """
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener.addheaders = [("User-Agent", UA), ("Referer", "https://www.bilibili.com/")]
    try:
        with opener.open(HOME_URL, timeout=20) as response:
            response.read(2048)
        req = urllib.request.Request(FINGER_URL, headers=HEADERS)
        with opener.open(req, timeout=20) as response:
            finger = json.loads(response.read().decode("utf-8"))
        data = finger.get("data") or {}
        if data.get("b_3"):
            set_cookie(jar, "buvid3", data["b_3"])
        if data.get("b_4"):
            set_cookie(jar, "buvid4", data["b_4"])
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        # 首页/finger 失败时不阻塞：后续搜索若被风控会单独报错
        pass
    return opener


def api_get_json(opener, url: str, retries: int = 3) -> dict:
    """带重试的 GET JSON；412/网络错误退避后重试。"""
    last_error = ""
    for attempt in range(retries):
        req = urllib.request.Request(url, headers=HEADERS)
        try:
            with opener.open(req, timeout=25) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
            if exc.code == 412:
                time.sleep(2 + attempt * 2)
            else:
                time.sleep(0.8 + attempt)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, http.client.IncompleteRead) as exc:
            last_error = repr(exc)
            time.sleep(0.8 + attempt)
    return {"code": -1, "message": last_error}


def search_videos(opener, keyword: str, cache: dict) -> list[dict]:
    """按最多播放排序搜索候选视频。"""
    cache_key = f"search:{keyword}"
    if cache_key in cache:
        payload = cache[cache_key]
    else:
        params = {
            "search_type": "video",
            "keyword": keyword,
            "order": "click",
            "page": 1,
            "page_size": 10,
        }
        url = f"{SEARCH_API}?{urllib.parse.urlencode(params)}"
        payload = api_get_json(opener, url)
        cache[cache_key] = payload
    if payload.get("code") != 0:
        return []
    results = (payload.get("data") or {}).get("result") or []
    candidates = []
    for item in results:
        bvid = item.get("bvid")
        if not bvid:
            continue
        pic = str(item.get("pic") or "")
        if pic.startswith("//"):
            pic = f"https:{pic}"
        candidates.append(
            {
                "bvid": bvid,
                "title": clean_html_title(item.get("title")),
                "pic": pic,
                "play": int(item.get("play") or 0),
                "author": item.get("author") or "",
                "duration": item.get("duration") or "",
            }
        )
    return candidates


def fetch_video_detail(opener, bvid: str, cache: dict) -> dict:
    """补全 view 接口中的 stat（点赞/收藏）和封面。"""
    cache_key = f"view:{bvid}"
    if cache_key in cache:
        payload = cache[cache_key]
    else:
        url = f"{VIEW_API}?bvid={urllib.parse.quote(bvid)}"
        payload = api_get_json(opener, url)
        cache[cache_key] = payload
    if payload.get("code") != 0:
        return {}
    return payload.get("data") or {}


def heat_score(play: int, like: int, favorite: int) -> int:
    return round(play * 0.3 + like * 0.5 + favorite * 1.0)


def collect_recipe_rows(index: list[dict]) -> list[dict]:
    """只处理有缺失的菜谱：无封面或缺视频；已有内容不重复下载。"""
    rows = []
    for row in index:
        need_cover = not row.get("cover")
        need_video = not row.get("videoBv")
        if need_cover or need_video:
            rows.append(row)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="只搜索/评分，不下载封面/不写映射")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 条，便于小样本验证")
    parser.add_argument("--delay", type=float, default=0.65, help="每次 B 站请求间隔（秒）")
    parser.add_argument("--top", type=int, default=TOP_CANDIDATES, help="每道菜取前 N 个搜索结果")
    args = parser.parse_args()

    index = load_json(INDEX_PATH, [])
    if not isinstance(index, list):
        raise SystemExit(f"无法读取目录：{INDEX_PATH}")
    rows = collect_recipe_rows(index)
    if args.limit:
        rows = rows[: args.limit]

    cache = load_json(SEARCH_CACHE_PATH, {})
    if not isinstance(cache, dict):
        cache = {}
    opener = create_opener()
    bindings = {}
    if not args.dry_run:
        previous = load_json(BINDINGS_PATH, {})
        bindings = previous.get("items", {}) if isinstance(previous, dict) else {}

    report = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "total": len(rows),
        "selected": [],
        "skipped": [],
    }
    print(f"待补菜谱 {len(rows)} 条；每道最多取 {args.top} 个候选")

    for pos, row in enumerate(rows, 1):
        recipe_title = row.get("title") or ""
        main_ingredients = row.get("mainIngredients") or []
        need_cover = not row.get("cover")
        need_video = not row.get("videoBv")

        # 先用「菜名 + 做法」；没有相关结果时再试去前缀核心词和纯菜名
        candidate_queries = [f"{recipe_title} 做法", recipe_title]
        for variant in title_variants(recipe_title):
            if 2 <= len(variant) <= 12:
                candidate_queries.append(f"{variant} 做法")
                candidate_queries.append(variant)
        search_queries = []
        for query in candidate_queries:
            if query and query not in search_queries:
                search_queries.append(query)
        search_queries = search_queries[:5]
        scored = []
        used_query = search_queries[0]
        seen_bvids = set()
        for keyword in search_queries:
            candidates = search_videos(opener, keyword, cache)
            time.sleep(max(args.delay, 0))
            # 先按标题/主料筛掉明显不相关的搜索结果，再查 view 详情
            relevant_search = []
            for candidate in candidates:
                if candidate["bvid"] in seen_bvids:
                    continue
                seen_bvids.add(candidate["bvid"])
                relevance = relevance_of(recipe_title, main_ingredients, candidate["title"])
                if relevance:
                    relevant_search.append({**candidate, "relevance": relevance})
            if not relevant_search:
                continue
            for candidate in relevant_search[: max(args.top, 1)]:
                detail = fetch_video_detail(opener, candidate["bvid"], cache)
                time.sleep(max(args.delay, 0))
                if not detail:
                    continue
                video_title = detail.get("title") or candidate["title"]
                relevance = relevance_of(recipe_title, main_ingredients, video_title)
                if not relevance:
                    continue
                stat = detail.get("stat") or {}
                play = int(stat.get("view") or candidate["play"] or 0)
                like = int(stat.get("like") or 0)
                favorite = int(stat.get("favorite") or 0)
                pic = detail.get("pic") or candidate["pic"]
                if pic.startswith("//"):
                    pic = f"https:{pic}"
                scored.append(
                    {
                        **candidate,
                        "videoTitle": video_title,
                        "pic": pic,
                        "play": play,
                        "like": like,
                        "favorite": favorite,
                        "heatScore": heat_score(play, like, favorite),
                        "relevance": relevance,
                    }
                )
            if scored:
                used_query = keyword
                break

        if not scored:
            report["skipped"].append(
                {"id": row["id"], "title": recipe_title, "reason": "没有相关视频（标题/主料均不匹配）"}
            )
            print(f"[{pos}/{len(rows)}] {recipe_title} → 无相关视频")
            continue

        # 相关候选中按综合热度选最高
        scored.sort(key=lambda item: item["heatScore"], reverse=True)
        selected = scored[0]
        cover_path = ""
        if need_cover:
            # 封面下载失败时换热度下一名，避免视频有封面却没有
            for candidate in scored:
                cover_path, error = download_cover(candidate["bvid"], candidate["pic"])
                if cover_path:
                    selected = candidate
                    break
                time.sleep(0.2)
            if not cover_path:
                report["skipped"].append(
                    {"id": row["id"], "title": recipe_title, "reason": "封面全部下载失败"}
                )
                print(f"[{pos}/{len(rows)}] {recipe_title} → 封面下载失败")
                continue

        binding = {
            "videoBv": selected["bvid"],
            "videoTitle": selected["videoTitle"],
            "heatScore": selected["heatScore"],
            "videoStats": {
                "play": selected["play"],
                "like": selected["like"],
                "favorite": selected["favorite"],
            },
            "searchQuery": used_query,
            "relevance": selected["relevance"],
            "replaceVideo": bool(row.get("videoBv")),
        }
        if cover_path:
            binding["cover"] = cover_path
        if not args.dry_run:
            bindings[str(row["id"])] = binding
        report["selected"].append({"id": row["id"], "title": recipe_title, **binding})
        print(
            f"[{pos}/{len(rows)}] {recipe_title} → {selected['bvid']} "
            f"{selected['heatScore']} ({binding['relevance']})"
        )

    save_json(REPORT_PATH, report)
    save_json(SEARCH_CACHE_PATH, cache)
    if not args.dry_run:
        save_json(
            BINDINGS_PATH,
            {
                "generatedAt": report["generatedAt"],
                "source": "Bilibili search order=click + view stat; score=play*0.3+like*0.5+favorite*1.0",
                "items": bindings,
            },
        )
    print(f"完成：选中 {len(report['selected'])} 条，跳过 {len(report['skipped'])} 条")
    print(f"报告：{REPORT_PATH}")
    if not args.dry_run:
        print(f"映射：{BINDINGS_PATH}")


if __name__ == "__main__":
    main()
