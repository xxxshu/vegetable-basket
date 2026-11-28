#!/usr/bin/env python3
"""
复检本次菜谱补全所选的 B 站视频（仅处理已有搜索绑定的菜谱）。

新规则（用户 2026-11-28 验收要求）：
  1. 排除 vlog / 吃播 / 旅游 / 景点 / 美食街 / 探店等噪声；
  2. 热度分 = 收藏数 × 1.0 + 点赞数 × 0.5（播放量不参与）；
  3. 本次补全涉及的菜谱，封面优先使用 B 站视频封面（覆盖原 HowToCook 封面）；
  4. 对用户明确给出的 5 个修正视频做人工覆盖，避免搜索结果排序差异。

运行：python scripts/revalidate_bilibili_recipe_videos.py
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fetch_bilibili_covers import HEADERS, UA, download_cover, normalize_title
from fetch_bilibili_recipe_videos import (
    api_get_json,
    create_opener,
    fetch_video_detail,
    is_safe_title_match,
    relevance_of,
    SEARCH_API,
)

ROOT = Path(__file__).resolve().parents[1]
INDEX_PATH = ROOT / "server" / "db" / "data" / "catalog" / "index.json"
BINDINGS_PATH = ROOT / "scripts" / "data" / "bilibili-search-bindings.json"
OVERRIDES_PATH = ROOT / "scripts" / "data" / "bilibili-search-overrides.json"
REPORT_PATH = ROOT / "scripts" / ".cache" / "bilibili-revalidate-report.json"

# 明确排除词：标题/作者/tag 命中即淘汰
NOISE_RE = re.compile(
    r"vlog|VLOG|吃播|旅游|旅行|景点|美食街|探店|打卡|攻略|逛吃|一日游|游玩|"
    r"夜市|集市|市场|街头|试吃|开箱|测评|合集|日常|大胃王|城市|周末|"
    r"citywalk|city\s*walk|旅行日记|吃遍|逛吃|美食街|探店",
    re.IGNORECASE,
)
NOISE_AUTHOR_RE = re.compile(r"探店|吃播|旅游|旅行|美食街|测评|vlog", re.IGNORECASE)
# 只保留「美食制作」分区；少量 215 需要标题精确，这里统一不用于自动选择
ALLOWED_TYPEIDS = {"76"}
MAX_TITLE_LEN = 40
TOP_SEARCH = 50


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def save_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def clean_title(title: str) -> str:
    return re.sub(r"<[^>]+>", "", html.unescape(str(title or ""))).strip()


def score(favorite: int, like: int) -> int:
    """新热度分：收藏权重 1，点赞权重 0.5；播放量不参与。"""
    return round(favorite * 1.0 + like * 0.5)


def is_noise(*texts: str) -> bool:
    return any(NOISE_RE.search(str(text or "")) for text in texts)


def search_candidates(opener, keyword: str) -> list[dict]:
    params = {
        "search_type": "video",
        "keyword": keyword,
        "order": "click",
        "page": 1,
        "page_size": TOP_SEARCH,
    }
    url = f"{SEARCH_API}?{urllib.parse.urlencode(params)}"
    payload = api_get_json(opener, url)
    if payload.get("code") != 0:
        return []
    candidates = []
    for item in (payload.get("data") or {}).get("result") or []:
        bvid = item.get("bvid")
        if not bvid:
            continue
        title = clean_title(item.get("title"))
        author = str(item.get("author") or "")
        tags = str(item.get("tag") or "")
        typeid = str(item.get("typeid") or "")
        pic = str(item.get("pic") or "")
        if pic.startswith("//"):
            pic = f"https:{pic}"
        candidates.append(
            {
                "bvid": bvid,
                "title": title,
                "author": author,
                "tag": tags,
                "typeid": typeid,
                "pic": pic,
                "play": int(item.get("play") or 0),
                "favorite": int(item.get("favorites") or 0),
                "like": int(item.get("like") or 0),
                "heatScore": score(int(item.get("favorites") or 0), int(item.get("like") or 0)),
            }
        )
    return candidates


def view_to_candidate(detail: dict, fallback: dict) -> dict:
    stat = detail.get("stat") or {}
    title = detail.get("title") or fallback.get("title") or ""
    favorite = int(stat.get("favorite") or fallback.get("favorite") or 0)
    like = int(stat.get("like") or fallback.get("like") or 0)
    pic = detail.get("pic") or fallback.get("pic") or ""
    if pic.startswith("//"):
        pic = f"https:{pic}"
    return {
        **fallback,
        "title": title,
        "pic": pic,
        "play": int(stat.get("view") or fallback.get("play") or 0),
        "favorite": favorite,
        "like": like,
        "heatScore": score(favorite, like),
    }


def choose_candidate(opener, recipe: dict, old_binding: dict) -> tuple[dict | None, str]:
    """按新规则选视频；返回 (候选, 原因/策略)。"""
    recipe_title = recipe.get("title") or ""
    main_ingredients = recipe.get("mainIngredients") or []
    query = old_binding.get("searchQuery") or f"{recipe_title} 做法"
    queries = [query, f"{recipe_title} 做法", f"{recipe_title} 教程"]
    seen = set()
    for keyword in queries:
        if keyword in seen:
            continue
        seen.add(keyword)
        candidates = search_candidates(opener, keyword)
        time.sleep(0.45)
        relevant = []
        for candidate in candidates:
            # 排除噪声、非美食制作分区、过长/多菜混合标题
            if candidate["typeid"] not in ALLOWED_TYPEIDS:
                continue
            if is_noise(candidate["title"], candidate["author"], candidate["tag"]):
                continue
            if len(candidate["title"]) > MAX_TITLE_LEN:
                continue
            relevance = relevance_of(recipe_title, main_ingredients, candidate["title"])
            if not relevance:
                continue
            relevant.append({**candidate, "relevance": relevance})
        if not relevant:
            continue
        relevant.sort(key=lambda item: item["heatScore"], reverse=True)
        # 取热度最高的几个补 view 详情，防止搜索页字段与详情不一致（控制请求量）
        for candidate in relevant[:3]:
            detail = fetch_video_detail(opener, candidate["bvid"], {})
            time.sleep(0.4)
            if not detail:
                continue
            candidate = view_to_candidate(detail, candidate)
            if is_noise(candidate["title"], candidate["author"], candidate["tag"]):
                continue
            relevance = relevance_of(recipe_title, main_ingredients, candidate["title"])
            if not relevance:
                continue
            candidate["relevance"] = relevance
            return candidate, f"search:{keyword}"
    return None, ""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 条，便于抽查")
    parser.add_argument("--ids", default="", help="只处理指定菜谱 id，逗号分隔（抽查用）")
    parser.add_argument("--delay", type=float, default=0.45, help="搜索请求间隔")
    args = parser.parse_args()

    index = load_json(INDEX_PATH, [])
    index_map = {str(row["id"]): row for row in index}
    bindings = load_json(BINDINGS_PATH, {})
    binding_items = bindings.get("items", {}) if isinstance(bindings, dict) else {}
    overrides = load_json(OVERRIDES_PATH, {}).get("items", {}) if OVERRIDES_PATH.exists() else {}
    opener = create_opener()

    report = {"total": len(binding_items), "selected": [], "skipped": []}
    rows = list(binding_items.items())
    # 用户手工补齐、原先没有搜索绑定的菜谱也要进入复检
    existing_ids = {recipe_id for recipe_id, _ in rows}
    for recipe_id in overrides:
        if recipe_id in index_map and recipe_id not in existing_ids:
            rows.append((recipe_id, {}))
    if args.ids:
        wanted = {item.strip() for item in args.ids.split(",") if item.strip()}
        rows = [item for item in rows if item[0] in wanted]
    if args.limit:
        rows = rows[: args.limit]

    for pos, (recipe_id, old_binding) in enumerate(rows, 1):
        recipe = index_map.get(recipe_id)
        if not recipe:
            continue
        recipe_title = recipe.get("title") or ""
        override = overrides.get(recipe_id)
        selected = None
        strategy = ""

        if override and override.get("videoBv"):
            # 用户指定修正视频：直接拉详情补全封面/数据；商芝肉可单独指定封面 BV
            detail = fetch_video_detail(opener, override["videoBv"], {})
            time.sleep(0.4)
            if detail:
                fallback = {
                    "bvid": override["videoBv"],
                    "title": override.get("title") or recipe_title,
                    "author": "",
                    "tag": "",
                    "typeid": "76",
                    "pic": detail.get("pic") or "",
                    "play": 0,
                    "favorite": 0,
                    "like": 0,
                    "heatScore": 0,
                }
                selected = view_to_candidate(detail, fallback)
                selected["relevance"] = "user-override"
                selected["coverKey"] = override.get("coverBv") or override["videoBv"]
                selected["coverPic"] = detail.get("pic") or ""
                if override.get("coverBv") and override["coverBv"] != override["videoBv"]:
                    cover_detail = fetch_video_detail(opener, override["coverBv"], {})
                    time.sleep(0.4)
                    if cover_detail:
                        selected["coverPic"] = cover_detail.get("pic") or ""
                strategy = "user-override"
        if selected is None:
            selected, strategy = choose_candidate(opener, recipe, old_binding)
        if selected is None:
            report["skipped"].append(
                {"id": int(recipe_id), "title": recipe_title, "reason": "复检无合格候选，保留原绑定"}
            )
            print(f"[{pos}/{len(rows)}] {recipe_title} → 保留原绑定（无合格候选）")
            continue

        cover_path, error = download_cover(
            selected.get("coverKey") or selected["bvid"],
            selected.get("coverPic") or selected["pic"],
        )
        if not cover_path:
            report["skipped"].append(
                {"id": int(recipe_id), "title": recipe_title, "reason": f"封面下载失败：{error}"}
            )
            print(f"[{pos}/{len(rows)}] {recipe_title} → 封面下载失败")
            continue

        binding_items[recipe_id] = {
            "videoBv": selected["bvid"],
            "videoTitle": selected["title"],
            "heatScore": selected["heatScore"],
            "videoStats": {
                "play": selected["play"],
                "like": selected["like"],
                "favorite": selected["favorite"],
            },
            "searchQuery": (
                strategy.replace("search:", "", 1)
                if strategy.startswith("search:")
                else f"{recipe_title} 做法"
            ),
            "relevance": selected["relevance"],
            "replaceVideo": True,
            "replaceCover": True,
            "cover": cover_path,
            "coverBv": selected.get("coverKey") or selected["bvid"],
            "revalidateStrategy": strategy,
        }
        report["selected"].append(
            {
                "id": int(recipe_id),
                "title": recipe_title,
                "videoBv": selected["bvid"],
                "videoTitle": selected["title"],
                "heatScore": selected["heatScore"],
                "strategy": strategy,
                "relevance": selected["relevance"],
            }
        )
        print(
            f"[{pos}/{len(rows)}] {recipe_title} → {selected['bvid']} "
            f"score={selected['heatScore']} ({strategy}/{selected['relevance']})"
        )

    save_json(REPORT_PATH, report)
    save_json(BINDINGS_PATH, {"generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "items": binding_items})
    print(f"完成：复检选中 {len(report['selected'])} 条，跳过 {len(report['skipped'])} 条")
    print(f"报告：{REPORT_PATH}")


if __name__ == "__main__":
    main()
