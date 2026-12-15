# backend/tests/test_pdf_ocr_and_toc.py
# contract-test-file: tooling
#
# Integration test for the PDF processing pipeline:
#   1. OCR via Mistral Document AI (mistral-ocr-2512 / OCR 3)
#   2. TOC / Legend detection via typed decisions and structured extraction
#
# PDFs under test:
#   - Prusa MK3.5 assembly manual  (~short, image-heavy)
#   - LCSC component datasheet     (~medium, technical)
#   - USB 1.1 specification        (~300+ pages, large)
#
# OCR results are cached as JSON files under test_results/pdf/ so the
# expensive Mistral call is skipped on subsequent runs.  Delete the cache
# file to force re-OCR.
#
# Run from project root:
#   python backend/tests/test_pdf_ocr_and_toc.py
#
# Or run only the TOC detection step (reads from cache):
#   python backend/tests/test_pdf_ocr_and_toc.py --toc-only
#
# Or run only a specific PDF (by short name):
#   python backend/tests/test_pdf_ocr_and_toc.py --pdf prusa
#   python backend/tests/test_pdf_ocr_and_toc.py --pdf lcsc
#   python backend/tests/test_pdf_ocr_and_toc.py --pdf usb

import argparse
import asyncio
import json
import logging
import sys
import time
from pathlib import Path
from typing import Any, Optional

# ---------------------------------------------------------------------------
# Project-root setup
# ---------------------------------------------------------------------------
PROJECT_ROOT = Path(__file__).parent.parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

import pytest as _pytest_import  # noqa: E402 — needed for skip guard below

try:
    from dotenv import load_dotenv  # noqa: E402
    load_dotenv(PROJECT_ROOT / ".env")

    from backend.core.api.app.utils.secrets_manager import SecretsManager  # noqa: E402
except ImportError as _exc:
    pytestmark = _pytest_import.mark.skip(reason=f"Backend dependencies not installed: {_exc}")
    SecretsManager = None  # type: ignore[assignment, misc]

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# PDF test targets
# ---------------------------------------------------------------------------
TEST_PDFS = {
    "prusa": {
        "name": "Prusa MK3.5 Assembly Manual",
        "url": "https://www.prusa3d.com/downloads/manual/prusa3d_manual_MK35_100_en.pdf",
        "expected_has_toc": True,
    },
    "lcsc": {
        "name": "LCSC Component Datasheet (C424093)",
        "url": "https://www.lcsc.com/datasheet/C424093.pdf",
        "expected_has_toc": False,
    },
    "usb": {
        "name": "USB 1.1 Specification (~300 pages)",
        "url": "http://esd.cs.ucr.edu/webres/usb11.pdf",
        "expected_has_toc": True,
    },
}

# Where to cache OCR results
CACHE_DIR = PROJECT_ROOT / "test_results" / "pdf"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

# How many pages (batches of 3) to check for TOC, starting from page 1
MISTRAL_OCR_MODEL = "mistral-ocr-2512"


# ---------------------------------------------------------------------------
# Step 1: Mistral OCR
# ---------------------------------------------------------------------------

async def run_ocr(pdf_key: str, pdf_url: str, mistral_api_key: str) -> dict[str, Any]:
    """
    Run Mistral OCR on a PDF URL.

    Returns the raw OCR response dict with per-page data.
    Caches the result to disk so repeated runs are free.
    """
    cache_file = CACHE_DIR / f"ocr_{pdf_key}.json"

    if cache_file.exists():
        logger.info(f"[{pdf_key}] Loading cached OCR result from {cache_file.name}")
        with cache_file.open("r", encoding="utf-8") as fh:
            return json.load(fh)

    logger.info(f"[{pdf_key}] Starting Mistral OCR for: {pdf_url}")
    t0 = time.monotonic()

    try:
        from mistralai import Mistral  # type: ignore
    except ImportError:
        raise RuntimeError(
            "mistralai package not installed. Run: pip install mistralai"
        )

    client = Mistral(api_key=mistral_api_key)

    # Mistral OCR only accepts HTTPS URLs directly.
    # For HTTP URLs we download the PDF and send it as base64.
    import urllib.request
    import base64

    if pdf_url.startswith("https://"):
        document_payload = {
            "type": "document_url",
            "document_url": pdf_url,
        }
    else:
        logger.info(f"[{pdf_key}] Non-HTTPS URL — downloading PDF to encode as base64")
        with urllib.request.urlopen(pdf_url, timeout=60) as resp:
            pdf_bytes = resp.read()
        b64_data = base64.b64encode(pdf_bytes).decode("ascii")
        document_payload = {
            "type": "document_url",
            "document_url": f"data:application/pdf;base64,{b64_data}",
        }

    response = client.ocr.process(
        model=MISTRAL_OCR_MODEL,
        document=document_payload,
        include_image_base64=False,  # We don't need base64 for this test
        table_format="html",
        extract_header=True,
        extract_footer=True,
    )

    elapsed = time.monotonic() - t0

    # Convert to plain dict for JSON serialisation
    pages = []
    for page in response.pages:
        pages.append({
            "index": page.index,
            "markdown": page.markdown,
            "images": [
                {"id": img.id, "top_left_x": img.top_left_x, "top_left_y": img.top_left_y,
                 "bottom_right_x": img.bottom_right_x, "bottom_right_y": img.bottom_right_y}
                for img in (page.images or [])
            ],
            "tables": [t.html if hasattr(t, "html") else str(t) for t in (page.tables or [])],
            "header": page.header,
            "footer": page.footer,
            "dimensions": {
                "width": page.dimensions.width if page.dimensions else None,
                "height": page.dimensions.height if page.dimensions else None,
                "dpi": page.dimensions.dpi if page.dimensions else None,
            } if page.dimensions else None,
        })

    result = {
        "pdf_key": pdf_key,
        "pdf_url": pdf_url,
        "model": response.model,
        "page_count": len(pages),
        "usage": {
            "pages_processed": response.usage_info.pages_processed if response.usage_info else None,
            "doc_size_bytes": response.usage_info.doc_size_bytes if response.usage_info else None,
        },
        "pages": pages,
        "elapsed_seconds": round(elapsed, 2),
    }

    # Persist to cache
    with cache_file.open("w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=2, ensure_ascii=False)

    logger.info(
        f"[{pdf_key}] OCR complete: {len(pages)} pages in {elapsed:.1f}s "
        f"(cached → {cache_file.name})"
    )
    return result


# ---------------------------------------------------------------------------
# Step 2: TOC / Legend detection through the product decision and extraction path
# ---------------------------------------------------------------------------

async def detect_toc_and_legend(
    pdf_key: str, ocr_result: dict[str, Any], secrets_manager: SecretsManager,
) -> dict[str, Any]:
    """Exercise the actual production TOC and glossary paths on the OCR result."""
    from backend.apps.pdf.services.toc_detector import detect_legend, detect_toc, find_toc_candidate_pages

    pages = [{
        **page, "page_num": page["index"] + 1,
    } for page in ocr_result["pages"]]
    prefix = f"[{pdf_key}]"
    candidates = await find_toc_candidate_pages(pages, secrets_manager, prefix)
    toc, legend = await asyncio.gather(
        detect_toc(pages, secrets_manager, prefix, candidate_pages=candidates),
        detect_legend(pages, secrets_manager, prefix),
    )
    per_page_tokens = {str(page["page_num"]): max(1, len(page.get("markdown") or "") // 4) for page in pages}
    result = {
        "pdf_key": pdf_key, "page_count": len(pages),
        "total_tokens_estimated": sum(per_page_tokens.values()), "per_page_tokens": per_page_tokens,
        "toc": toc, "legend": legend,
    }
    out_file = CACHE_DIR / f"toc_legend_{pdf_key}.json"
    out_file.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    return result


# ---------------------------------------------------------------------------
# Reporting helpers
# ---------------------------------------------------------------------------

def _print_separator(title: str) -> None:
    print(f"\n{'=' * 70}")
    print(f"  {title}")
    print('=' * 70)


def _print_ocr_summary(pdf_key: str, ocr: dict[str, Any]) -> None:
    _print_separator(f"OCR RESULT — {TEST_PDFS[pdf_key]['name']}")
    print(f"  Pages : {ocr['page_count']}")
    print(f"  Model : {ocr.get('model', 'n/a')}")
    print(f"  Usage : {ocr.get('usage', {})}")
    print(f"  Time  : {ocr.get('elapsed_seconds', '(cached)')}s")

    # Show first page excerpt
    if ocr["pages"]:
        first_md = (ocr["pages"][0].get("markdown") or "")[:500]
        print(f"\n  --- First 500 chars of page 1 ---\n{first_md}\n  [...]")


def _print_toc_legend_summary(pdf_key: str, result: dict[str, Any]) -> None:
    _print_separator(f"TOC / LEGEND — {TEST_PDFS[pdf_key]['name']}")
    print(f"  Pages         : {result['page_count']}")
    print(f"  Total tokens~ : {result['total_tokens_estimated']:,}")

    toc = result.get("toc", {})
    print(f"\n  TOC detected  : {toc.get('detected')}")
    if toc.get("detected"):
        print(f"  TOC pages     : {toc.get('source_pages')}")
        chapters = toc.get("chapters", [])
        print(f"  TOC chapters  : {len(chapters)}")
        for ch in chapters[:10]:
            page_ref = f" → p.{ch['page']}" if ch.get("page") else ""
            print(f"    • {ch['title']}{page_ref}")
        if len(chapters) > 10:
            print(f"    ... and {len(chapters) - 10} more")

    legend = result.get("legend", {})
    print(f"\n  Legend detected: {legend.get('detected')}")
    if legend.get("detected"):
        print(f"  Legend pages   : {legend.get('source_pages')}")
        content_preview = (legend.get("content") or "")[:300]
        print(f"  Legend preview : {content_preview}")


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

async def main(pdf_filter: Optional[str] = None, toc_only: bool = False) -> None:
    # Fetch API keys from Vault
    logger.info("Initialising SecretsManager …")
    sm = SecretsManager()
    await sm.initialize()

    mistral_key = await sm.get_secret("kv/data/providers/mistral_ai", "api_key")

    if not mistral_key:
        raise RuntimeError("Mistral API key not found in Vault at kv/data/providers/mistral_ai")
    # Select which PDFs to process
    targets = {k: v for k, v in TEST_PDFS.items() if pdf_filter is None or k == pdf_filter}
    if not targets:
        print(f"No PDFs matched filter '{pdf_filter}'. Valid keys: {list(TEST_PDFS.keys())}")
        return

    all_results: dict[str, dict] = {}

    for pdf_key, pdf_info in targets.items():
        logger.info(f"\n{'─' * 60}")
        logger.info(f"Processing: {pdf_info['name']}")
        logger.info(f"URL: {pdf_info['url']}")
        logger.info(f"{'─' * 60}")

        # ── Step 1: OCR ────────────────────────────────────────────────────
        if not toc_only:
            ocr = await run_ocr(pdf_key, pdf_info["url"], mistral_key)
        else:
            cache_file = CACHE_DIR / f"ocr_{pdf_key}.json"
            if not cache_file.exists():
                logger.error(
                    f"[{pdf_key}] --toc-only requires a cached OCR file at {cache_file}. "
                    "Run without --toc-only first."
                )
                continue
            logger.info(f"[{pdf_key}] --toc-only: loading cached OCR from {cache_file.name}")
            with cache_file.open("r", encoding="utf-8") as fh:
                ocr = json.load(fh)

        _print_ocr_summary(pdf_key, ocr)

        # ── Step 2: TOC / Legend detection ─────────────────────────────────
        toc_legend = await detect_toc_and_legend(pdf_key, ocr, sm)
        _print_toc_legend_summary(pdf_key, toc_legend)

        all_results[pdf_key] = {
            "ocr_pages": ocr["page_count"],
            "toc_detected": toc_legend["toc"]["detected"],
            "toc_chapters": len(toc_legend["toc"].get("chapters", [])),
            "legend_detected": toc_legend["legend"]["detected"],
            "total_tokens": toc_legend["total_tokens_estimated"],
        }

    # ── Final summary table ─────────────────────────────────────────────────
    if all_results:
        _print_separator("SUMMARY")
        print(f"  {'PDF':<8} {'Pages':>6} {'TOC':>5} {'Chapters':>9} {'Legend':>7} {'~Tokens':>10}")
        print(f"  {'-'*8} {'-'*6} {'-'*5} {'-'*9} {'-'*7} {'-'*10}")
        for key, r in all_results.items():
            print(
                f"  {key:<8} {r['ocr_pages']:>6} "
                f"{'YES' if r['toc_detected'] else 'no':>5} "
                f"{r['toc_chapters']:>9} "
                f"{'YES' if r['legend_detected'] else 'no':>7} "
                f"{r['total_tokens']:>10,}"
            )
        print()

    logger.info("All done. Results cached under test_results/pdf/")


# ---------------------------------------------------------------------------

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="PDF OCR + TOC/Legend detection test")
    parser.add_argument(
        "--pdf",
        choices=list(TEST_PDFS.keys()),
        default=None,
        help="Only process a specific PDF (default: all three)",
    )
    parser.add_argument(
        "--toc-only",
        action="store_true",
        help="Skip OCR step (use cached results) and only run TOC/legend detection",
    )
    args = parser.parse_args()
    asyncio.run(main(pdf_filter=args.pdf, toc_only=args.toc_only))
