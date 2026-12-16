"""Run with KiroCrew's Python. Only use the checked-in synthetic corpus."""
import argparse
from importlib.metadata import version
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

from kiro_crew.knowledge.retrieval import HybridRetriever
from kiro_crew.knowledge.store import KnowledgeStore


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--holdout", action="store_true")
    name = "knowledge-retrieval-holdout" if parser.parse_args().holdout else "knowledge-retrieval"
    fixture = Path(__file__).parent / "fixtures" / f"{name}.json"
    corpus = json.loads(fixture.read_text(encoding="utf-8"))
    with TemporaryDirectory() as directory:
        store = KnowledgeStore(str(Path(directory) / "bench.db"))
        try:
            for name, body in corpus["documents"].items():
                store.add_item(name, body, "document")
            search = HybridRetriever(store)
            rows = []
            for _, query, _ in corpus["cases"]:
                start = perf_counter()
                hits = search.search(query, limit=5)
                rows.append({
                    "query": query,
                    "ms": (perf_counter() - start) * 1000,
                    "hits": [{"title": hit["title"], "excerpt": hit["content"]}
                             for hit in hits[:5]],
                })
            print(json.dumps({"engine": "KiroCrew " + version("kirocrew"), "rows": rows}))
        finally:
            store.close()


if __name__ == "__main__":
    run()
