"""Opposite folder moves must not commit a cycle across Cloud Run workers."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Lock

import pytest
from google.api_core.exceptions import Aborted

from advault import store


class MemoryNodes:
    """Versioned document reads with the real Firestore transaction retry wrapper."""

    def __init__(self, concurrent=False):
        self.nodes = {
            "a": {"type": "folder", "name": "A", "parentId": None},
            "b": {"type": "folder", "name": "B", "parentId": None},
            "board": {"type": "board", "name": "Board", "parentId": "a"},
        }
        self.versions = dict.fromkeys(self.nodes, 0)
        self.lock = Lock()
        self.barrier = Barrier(2) if concurrent else None
        self.conflicts = 0

    def collection(self, name):
        assert name == "nodes"
        return self

    def document(self, nid):
        db = self

        class Ref:
            def get(self, transaction=None):
                with db.lock:
                    data = deepcopy(db.nodes.get(nid))
                    if transaction is not None:
                        transaction.reads[nid] = db.versions.get(nid, 0)

                class Snapshot:
                    exists = data is not None

                    def to_dict(self):
                        return deepcopy(data)

                return Snapshot()

            def update(self, fields):
                # Also reproduce the old nontransactional interleaving on the RED run.
                if db.barrier:
                    db.barrier.wait(timeout=5)
                with db.lock:
                    db.nodes[nid].update(deepcopy(fields))
                    db.versions[nid] += 1

        ref = Ref()
        ref.id = nid
        return ref

    def transaction(self):
        db = self

        class Transaction:
            _read_only = False
            _max_attempts = 5
            attempts = 0

            def _clean_up(self):
                self.reads, self.writes = {}, []

            def _begin(self, retry_id=None):
                self.attempts += 1
                self._id = str(id(self)).encode()

            def update(self, ref, fields):
                self.writes.append((ref.id, deepcopy(fields)))

            def _commit(self):
                if db.barrier and self.attempts == 1:
                    db.barrier.wait(timeout=5)
                with db.lock:
                    if any(db.versions.get(nid, 0) != version for nid, version in self.reads.items()):
                        db.conflicts += 1
                        raise Aborted("A document read by the transaction changed")
                    for nid, fields in self.writes:
                        db.nodes[nid].update(fields)
                        db.versions[nid] += 1

            def _rollback(self):
                pass

        return Transaction()


def test_opposite_folder_moves_retry_and_reject_the_cycle(monkeypatch):
    db = MemoryNodes(concurrent=True)
    monkeypatch.setattr(store, "db", lambda: db)

    def move(nid, parent):
        try:
            store.update_node(nid, {"parentId": parent})
            return "moved"
        except ValueError as exc:
            assert str(exc) == "Cannot move a folder into itself"
            return "rejected"

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda pair: move(*pair), [("a", "b"), ("b", "a")]))

    assert sorted(results) == ["moved", "rejected"]
    assert db.conflicts == 1  # Firestore's real decorator retried the stale reader.
    for nid in db.nodes:
        seen = set()
        while nid:
            assert nid not in seen
            seen.add(nid)
            nid = db.nodes[nid]["parentId"]


def test_valid_move_preserves_node_fields_and_can_return_to_root(monkeypatch):
    db = MemoryNodes()
    monkeypatch.setattr(store, "db", lambda: db)
    moved = store.update_node("a", {"parentId": "b", "name": "Renamed", "order": 7})
    assert (moved["id"], moved["parentId"], moved["name"], moved["order"]) == ("a", "b", "Renamed", 7)
    assert db.nodes["board"]["parentId"] == "a"
    assert store.update_node("a", {"parentId": None})["parentId"] is None


@pytest.mark.parametrize("parent", ["missing", "board"])
def test_move_rejects_nonfolder_parent_without_changing_node(monkeypatch, parent):
    db = MemoryNodes()
    monkeypatch.setattr(store, "db", lambda: db)
    with pytest.raises(ValueError, match="Parent must be a folder"):
        store.update_node("a", {"parentId": parent})
    assert db.nodes["a"]["parentId"] is None
