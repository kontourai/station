"""Run KiroCrew offline on a synthetic fixture or a public benchmark export."""

import argparse
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

from kiro_crew.knowledge.retrieval import HybridRetriever
from kiro_crew.knowledge.store import KnowledgeStore


def check_empty_search(store, query):
    # KiroCrew 0.15.0 converts SQLite keyword errors to []. Confirm an empty
    # result directly so a failed search cannot score as a correct abstention.
    expression = HybridRetriever._sanitize_fts5_query(query)
    if expression and store.db.execute(
        "SELECT 1 FROM items_fts WHERE items_fts MATCH ? LIMIT 1", (expression,)
    ).fetchone():
        raise RuntimeError("KiroCrew returned no results for an indexed match")


def benchmark(documents, queries):
    if not documents or not queries:
        raise ValueError("Empty retrieval benchmark")
    with TemporaryDirectory() as directory:
        store = KnowledgeStore(str(Path(directory) / "bench.db"))
        try:
            for title, body in documents.items():
                store.add_item(title, body, "document")
            search = HybridRetriever(store)
            rows = []
            for query in queries:
                start = perf_counter()
                hits = search.search(query, limit=5)
                ms = (perf_counter() - start) * 1000
                if not hits:
                    check_empty_search(store, query)
                citations = []
                for hit in hits[:5]:
                    title, body = hit["title"], hit["content"]
                    if not body or documents.get(title) != body:
                        raise ValueError("Unverifiable KiroCrew citation")
                    citations.append({"title": title, "excerpt": body})
                rows.append({"query": query, "ms": ms, "hits": citations})
            return rows
        finally:
            store.close()


def public_run(corpus):
    documents = {doc_id + ".md": body for doc_id, body in corpus["documents"]}
    if len(documents) != len(corpus["documents"]):
        raise ValueError("Duplicate public document ID")
    # Keep the first appearance of each judged question in the relevance file.
    ids = corpus["ids"]
    rows = benchmark(documents, [corpus["queries"][key] for key in ids])
    for key, row in zip(ids, rows, strict=True):
        row["id"] = key
        row["hits"] = [hit["title"].removesuffix(".md") for hit in row["hits"]]
    encoded = json.dumps(corpus["documents"], ensure_ascii=False, separators=(",", ":"))
    return {
        "name": corpus["name"],
        "corpusSha256": sha256(encoded.encode("utf-8")).hexdigest(),
        "rows": rows,
    }


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    for name in (
        "holdout", "field", "independent", "final", "confirmation", "challenge", "replication", "missing"
    ):
        group.add_argument("--" + name, action="store_const", const=name, dest="fixture")
    group.add_argument("--public", type=Path, metavar="EXPORT.json")
    args = parser.parse_args()
    result = {"engine": "KiroCrew " + version("kirocrew")}
    if args.public:
        corpora = json.loads(args.public.read_text(encoding="utf-8"))
        if not corpora:
            raise ValueError("Empty public benchmark export")
        result["runs"] = [public_run(corpus) for corpus in corpora]
    else:
        suffix = "-" + args.fixture if args.fixture else ""
        fixture = Path(__file__).parent / "fixtures" / f"knowledge-retrieval{suffix}.json"
        corpus = json.loads(fixture.read_text(encoding="utf-8"))
        encoded = json.dumps(corpus["documents"], ensure_ascii=False, separators=(",", ":"))
        result["corpusSha256"] = sha256(encoded.encode("utf-8")).hexdigest()
        result["rows"] = benchmark(corpus["documents"], [q for _, q, _ in corpus["cases"]])
    print(json.dumps(result))


if __name__ == "__main__":
    run()
