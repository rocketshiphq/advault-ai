"""A failed background read must leave the ordinary request path usable."""

from datetime import datetime, timezone

from advault import store


def test_warmup_runs_once_and_request_retries_after_failure(monkeypatch, caplog):
    cache = store.AdCache()
    reads = 0

    class Snapshot:
        id = "meta_123"

        def to_dict(self):
            return {
                "brand": {"name": "Test"}, "text": {"body": "Copy"},
                "boardIds": ["board-1"], "updatedAt": datetime.now(timezone.utc),
            }

    class Query:
        def order_by(self, field):
            assert field == "updatedAt"
            return self

        def stream(self):
            nonlocal reads
            reads += 1
            if reads == 1:
                raise RuntimeError("private Firestore detail")
            return iter([Snapshot()])

    class DB:
        def collection(self, name):
            assert name == "ads"
            return Query()

    monkeypatch.setattr(store, "db", lambda: DB())
    with caplog.at_level("INFO", logger="advault.store"):
        cache.start_warmup()
        cache.start_warmup()
        cache._warm_thread.join(timeout=2)

    assert not cache._warm_thread.is_alive()
    assert cache._warm_thread.daemon
    assert reads == 1
    assert cache.last == 0
    assert "RuntimeError" in caplog.text
    assert "private Firestore detail" not in caplog.text

    cache.refresh()  # The next normal request retries rather than seeing an empty warm cache.
    assert reads == 2
    assert cache.ads["meta_123"]["_search"] == "test copy"
    assert cache.last > 0
