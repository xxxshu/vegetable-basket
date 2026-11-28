#!/usr/bin/env python3
"""
临时改进：为「有 B 站视频、但目录封面为空」的菜谱下载 B 站官方封面。

原理：
  1. 读取 server/db/data/catalog/index.json，筛出 cover 为空且 videoBv 非空的菜谱；
  2. 调用 B 站公开接口 https://api.bilibili.com/x/web-interface/view?bvid=...，
     取 data.pic（视频主封面原图）和 data.title；
  3. 只用「菜谱标题完整出现在视频标题中」的安全匹配，避免封面错配；
     同 BV 被多道菜复用时，只给标题能对上的菜谱使用，泛化视频/合集一律跳过；
  4. 下载封面到 public/images/recipes/bili-<BV>.jpg，并生成按菜谱 id 索引的
     scripts/data/bilibili-covers.json 供构建脚本使用。

依赖：Python 3 标准库（urllib/json/pathlib），不新增第三方依赖。
运行：
  python scripts/fetch_bilibili_covers.py --dry-run
  python scripts/fetch_bilibili_covers.py
"""

from __future__ import annotations

import argparse
import html
import http.client
import io
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

try:
    # Pillow 只用于压缩封面，减少仓库体积；没有 Pillow 时退回原图保存
    from PIL import Image
except ImportError:  # pragma: no cover - 取决于本机环境
    Image = None

ROOT = Path(__file__).resolve().parents[1]
INDEX_PATH = ROOT / "server" / "db" / "data" / "catalog" / "index.json"
ASSET_DIR = ROOT / "public" / "images" / "recipes"
MAP_PATH = ROOT / "scripts" / "data" / "bilibili-covers.json"
CACHE_PATH = ROOT / "scripts" / ".cache" / "bilibili-view-cache.json"
REPORT_PATH = ROOT / "scripts" / ".cache" / "bilibili-cover-report.json"
VIEW_API = "https://api.bilibili.com/x/web-interface/view?bvid={bv}"
VIEW_AID_API = "https://api.bilibili.com/x/web-interface/view?aid={aid}"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Referer": "https://www.bilibili.com/"}

# 菜名中常见的同义写法：用于「番茄/西红柿」「土豆/马铃薯」等不改变菜品的替换
TITLE_SYNONYMS = [
    ("西红柿", "番茄"),
    ("蕃茄", "番茄"),
    ("马铃薯", "土豆"),
    ("洋芋", "土豆"),
    ("土司", "吐司"),
    ("尖椒", "辣椒"),
    ("鸡蛋", "蛋"),
    ("鸡子", "蛋"),
]

# 只去掉不影响菜品本体的做法/工具前缀，例如「电饭煲版红烧肉」→「红烧肉」
STYLE_PREFIXES = [
    "电饭煲版",
    "电饭煲",
    "电饭锅版",
    "电饭锅",
    "烤箱版",
    "烤箱",
    "空气炸锅版",
    "空气炸锅",
    "微波炉版",
    "微波炉",
    "平底锅版",
    "懒人版",
    "简易版",
    "快手版",
    "家常版",
    "家庭版",
    "秘制版",
    "低脂版",
    "减脂版",
    "健康版",
    "凉拌版",
    "凉拌",
    "开店级别",
    "M记同款",
    "KFC同款",
    "麦当劳同款",
    "干煎",
    "香煎",
    "煎烤",
    "盐煎",
    "完美",
    "无厨师机",
    "现腌",
    "微波",
    "湖南家常",
    "徽派",
    "韩国",
    "简易",
    "基础",
    "半成品",
    "脆口",
    "中式",
    "家常",
    # 口味/做法前缀：不影响菜名核心（酸辣土豆丝 → 土豆丝）
    "酸辣",
    "香辣",
    "麻辣",
    "蒜蓉",
    "蒜香",
    "清炒",
    "清蒸",
    "白灼",
    "干锅",
    "水煮",
]


def normalize_title(value: str) -> str:
    """去掉括号说明、空白/标点后比较标题；保留中文、数字和字母。"""
    text = html.unescape(str(value or ""))
    # 「电饭煲版蛋糕（废手版）」括号里是说明，不参与菜名匹配
    text = re.sub(r"[（(][^）)]*[）)]", "", text)
    text = text.lower()
    text = re.sub(r"[\s\W_]+", "", text, flags=re.UNICODE)
    return text


def apply_synonyms(text: str) -> str:
    """把常见同义食材名统一，便于「西红柿炒鸡蛋」匹配「番茄炒蛋」。"""
    for source, target in TITLE_SYNONYMS:
        text = text.replace(normalize_title(source), normalize_title(target))
    return text


def title_variants(title: str) -> list[str]:
    """生成安全匹配候选：原菜名 + 反复去工具/风格前缀 + 同义词归一。"""
    normalized = normalize_title(title)
    variants = {normalized, apply_synonyms(normalized)}

    stripped = normalized
    # 「电饭煲版M记同款薯饼」需要连续去掉多个前缀；最多 3 层，避免误伤
    for _ in range(3):
        changed = False
        for prefix in STYLE_PREFIXES:
            p = normalize_title(prefix)
            if stripped.startswith(p) and len(stripped) > len(p):
                stripped = stripped[len(p):]
                if stripped:
                    variants.add(stripped)
                    variants.add(apply_synonyms(stripped))
                changed = True
                break
        if not changed:
            break

    return [item for item in variants if item]


def is_safe_title_match(recipe_title: str, video_title: str) -> bool:
    """
    安全匹配：菜名（原菜名或去工具前缀后的核心菜名）完整出现在视频标题里。
    - 长度 >= 3 的菜名允许子串匹配；
    - 2 字菜名仅在完全一致，或菜名本身带有「电饭煲版/凉拌」等前缀、核心 2 字菜名
      完整出现在视频标题里时算匹配（避免「鸡蛋」「炒饭」这类泛称误配）；
    - 不做 desc 模糊匹配，宁可跳过也不放错封面。
    """
    recipe_full = normalize_title(recipe_title)
    video_variants = title_variants(video_title)
    for recipe_variant in title_variants(recipe_title):
        if len(recipe_variant) >= 3:
            if any(recipe_variant in video_variant for video_variant in video_variants):
                return True
            continue
        # 2 字：完整一致，或去掉了风格前缀后的核心菜名（如「电饭煲版蛋糕」→「蛋糕」）
        if any(recipe_variant == video_variant for video_variant in video_variants):
            return True
        if recipe_variant == recipe_full and any(
            recipe_variant in video_variant for video_variant in video_variants
        ):
            return True
        if recipe_variant != recipe_full and any(
            recipe_variant in video_variant for video_variant in video_variants
        ):
            return True
    return False


def match_method(recipe_title: str, video_title: str) -> str:
    """返回匹配强度，写入报告便于抽查。"""
    normalized = normalize_title(recipe_title)
    video = normalize_title(video_title)
    if normalized and normalized in video:
        return "exact-title"
    if is_safe_title_match(recipe_title, video_title):
        return "normalized-title"
    return ""


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def save_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def fetch_view(key: str) -> dict:
    """调用 B 站 view 接口；兼容 BV 号和 cook 数据中残留的 av 号，失败返回错误信息。"""
    if re.fullmatch(r"BV[0-9A-Za-z]+", key):
        url = VIEW_API.format(bv=key)
    else:
        digits = re.sub(r"\D", "", key)
        if not digits:
            return {"key": key, "error": "invalid video id"}
        url = VIEW_AID_API.format(aid=digits)
    req = urllib.request.Request(url, headers=HEADERS)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            payload = json.loads(response.read().decode("utf-8"))
        data = payload.get("data") or {}
        if payload.get("code") != 0 or not data:
            return {
                "key": key,
                "error": f"api code={payload.get('code')} message={payload.get('message')}",
            }
        return {
            "key": key,
            "bv": data.get("bvid") or key,
            "title": data.get("title") or "",
            "pic": data.get("pic") or "",
            "owner": (data.get("owner") or {}).get("name") or "",
            "desc": data.get("desc") or "",
        }
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        return {"key": key, "error": repr(exc)}


def download_cover(bv: str, pic_url: str) -> tuple[str, str]:
    """
    下载视频封面到本地；返回 (本地相对路径, 错误信息)。
    校验文件头，避免把错误页/空文件当封面。
    """
    if not pic_url:
        return "", "empty pic"
    url = pic_url.replace("http://", "https://", 1)
    last_error = ""
    body = b""
    for attempt in range(3):
        req = urllib.request.Request(url, headers=HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=45) as response:
                body = response.read()
            break
        except (
            urllib.error.URLError,
            TimeoutError,
            http.client.IncompleteRead,
            ConnectionResetError,
            OSError,
        ) as exc:
            last_error = repr(exc)
            time.sleep(1 + attempt)
    if not body:
        return "", last_error or "empty response"
    if not (body.startswith(b"\xff\xd8\xff") or body.startswith(b"\x89PNG")):
        return "", "invalid image header"
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    safe_key = re.sub(r"[^0-9A-Za-z]+", "_", bv)
    if Image is not None:
        # 卡片最大展示约 300px，压到 960px 宽足够清晰，同时显著减小仓库体积
        image = Image.open(io.BytesIO(body))
        if image.mode not in ("RGB", "L"):
            image = image.convert("RGB")
        image.thumbnail((960, 960), Image.Resampling.LANCZOS)
        filename = f"bili-{safe_key}.webp"
        image.save(ASSET_DIR / filename, "WEBP", quality=82, method=6)
    else:
        filename = f"bili-{safe_key}.jpg"
        (ASSET_DIR / filename).write_bytes(body)
    return f"/images/recipes/{filename}", ""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="只匹配并输出报告，不下载/不写映射")
    parser.add_argument(
        "--allow-any",
        action="store_true",
        help="按 BV 直接使用对应视频封面（接受泛化标题/合集；仍保证是菜谱跳转的那个视频）",
    )
    parser.add_argument("--sleep", type=float, default=0.35, help="每次 B 站接口请求间隔（秒）")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 个 BV，便于小规模验证")
    args = parser.parse_args()

    index = load_json(INDEX_PATH, [])
    if not isinstance(index, list):
        raise SystemExit(f"无法读取目录：{INDEX_PATH}")

    # 只看「有视频且当前没有本地封面」的菜谱；已有封面的不覆盖
    candidates = [row for row in index if row.get("videoBv") and not row.get("cover")]
    # 同一 BV 只请求一次
    bv_to_records: dict[str, list[dict]] = {}
    for row in candidates:
        bv_to_records.setdefault(str(row["videoBv"]), []).append(row)
    bv_list = list(bv_to_records.keys())
    if args.limit:
        bv_list = bv_list[: args.limit]

    cache = load_json(CACHE_PATH, {})
    if not isinstance(cache, dict):
        cache = {}
    views: dict[str, dict] = {}
    errors: list[dict] = []

    print(f"候选菜谱 {len(candidates)} 条 / 唯一 BV {len(bv_to_records)} 个；本次请求 {len(bv_list)} 个")
    for pos, bv in enumerate(bv_list, 1):
        view = cache.get(bv)
        # 历史缓存里的错误可能是 av 号导致的请求错误，重新请求一次
        if not view or view.get("error"):
            view = fetch_view(bv)
            cache[bv] = view
            # 每个请求后落缓存，进程中断也不丢已查到的数据
            save_json(CACHE_PATH, cache)
            time.sleep(max(args.sleep, 0))
        views[bv] = view
        if view.get("error"):
            errors.append({"bv": bv, "error": view["error"]})
        if pos % 20 == 0 or pos == len(bv_list):
            print(f"  接口进度 {pos}/{len(bv_list)}")
    save_json(CACHE_PATH, cache)

    # 严格按标题匹配：只有标题能完整对上的记录才进入下载/映射
    matched: list[dict] = []
    skipped: list[dict] = []
    for bv, records in bv_to_records.items():
        if args.limit and bv not in views:
            continue
        view = views.get(bv) or {}
        if view.get("error") or not view.get("title"):
            for record in records:
                skipped.append({"id": record["id"], "title": record["title"], "bv": bv, "reason": view.get("error") or "no title"})
            continue
        video_title = view["title"]
        distinct_group_titles = len({normalize_title(record["title"]) for record in records})
        group_matched: list[dict] = []
        if args.allow_any:
            # 用户确认：泛化标题/合集也接受，只要封面来自该菜谱跳转的 BV
            for record in records:
                group_matched.append(
                    {
                        "id": int(record["id"]),
                        "title": record["title"],
                        "bv": bv,
                        "bvid": view.get("bv") or bv,
                        "videoTitle": video_title,
                        "pic": view.get("pic") or "",
                        "matchedBy": "linked-video",
                        "sourceGroupSize": len(records),
                    }
                )
            matched.extend(group_matched)
            continue
        for record in records:
            match_type = match_method(record["title"], video_title)
            # 同一 BV 对应多道不同菜时，只有完整菜名命中才安全；
            # 「电饭煲版X」这类去前缀命中可能是多菜合集，不能给多道不同的菜共用一张封面。
            if match_type == "normalized-title" and distinct_group_titles > 1:
                skipped.append(
                    {
                        "id": record["id"],
                        "title": record["title"],
                        "bv": bv,
                        "videoTitle": video_title,
                        "reason": "同视频对应多道不同菜，去前缀匹配不能保证封面就是当前菜",
                    }
                )
                continue
            if match_type:
                group_matched.append(
                    {
                        "id": int(record["id"]),
                        "title": record["title"],
                        "bv": bv,
                        "bvid": view.get("bv") or bv,
                        "videoTitle": video_title,
                        "pic": view.get("pic") or "",
                        "matchedBy": match_type,
                        "sourceGroupSize": len(records),
                    }
                )
            else:
                skipped.append(
                    {
                        "id": record["id"],
                        "title": record["title"],
                        "bv": bv,
                        "videoTitle": video_title,
                        "reason": "视频标题不包含菜名（可能是合集/泛化视频）",
                    }
                )
        # 同一视频同时命中多道不同菜名 → 封面归属不唯一，全部跳过
        matched_title_set = {normalize_title(item["title"]) for item in group_matched}
        if len(matched_title_set) > 1:
            for item in group_matched:
                skipped.append(
                    {
                        "id": item["id"],
                        "title": item["title"],
                        "bv": bv,
                        "videoTitle": video_title,
                        "reason": "同一视频同时包含多道不同菜名，封面归属不唯一",
                    }
                )
        else:
            matched.extend(group_matched)

    # 下载：同一 BV 只下一次；只有被安全匹配的记录才使用
    downloaded: dict[str, str] = {}
    download_errors: list[dict] = []
    if not args.dry_run:
        ASSET_DIR.mkdir(parents=True, exist_ok=True)
        matched_bvs = sorted({item["bv"] for item in matched})
        for pos, bv in enumerate(matched_bvs, 1):
            cover, error = download_cover(bv, (views.get(bv) or {}).get("pic") or "")
            if cover:
                downloaded[bv] = cover
            else:
                download_errors.append({"bv": bv, "error": error})
            if pos % 20 == 0 or pos == len(matched_bvs):
                print(f"  封面下载 {pos}/{len(matched_bvs)}")
            time.sleep(min(max(args.sleep, 0), 1.0))

    # 映射按菜谱 id：即使同一 BV 被多条菜谱引用，也只在标题匹配时写入；
    # 保留之前已下载的映射，避免重复运行脚本时把已有封面覆盖掉
    existing_map = {}
    if not args.dry_run:
        existing_payload = load_json(MAP_PATH, {})
        existing_map = existing_payload.get("items", {}) if isinstance(existing_payload, dict) else {}
    map_items: dict[str, dict] = dict(existing_map)
    for item in matched:
        cover = downloaded.get(item["bv"])
        if not cover:
            continue
        map_items[str(item["id"])] = {
            "bv": item["bv"],
            "bvid": item.get("bvid") or item["bv"],
            "cover": cover,
            "videoTitle": item["videoTitle"],
            "matchedBy": item["matchedBy"],
        }

    report = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "candidates": len(candidates),
        "uniqueBv": len(bv_to_records),
        "matchedRecords": len(matched),
        "matchedBv": len({item["bv"] for item in matched}),
        "downloadedCovers": len(downloaded),
        "matched": matched,
        "skipped": skipped,
        "errors": errors + download_errors,
        "items": list(map_items.values()),
    }
    save_json(REPORT_PATH, report)

    if not args.dry_run:
        save_json(
            MAP_PATH,
            {
                "generatedAt": report["generatedAt"],
                "source": "Bilibili view API data.pic; matched by recipe title in video title",
                "items": map_items,
            },
        )

    print(
        f"匹配菜谱 {len(matched)} 条 / BV {report['matchedBv']} 个；"
        f"下载封面 {len(downloaded)} 个；跳过 {len(skipped)} 条；错误 {len(report['errors'])} 条"
    )
    print(f"报告：{REPORT_PATH}")
    if not args.dry_run:
        print(f"映射：{MAP_PATH}")


if __name__ == "__main__":
    main()
