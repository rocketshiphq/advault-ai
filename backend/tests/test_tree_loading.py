from advault import store
import main
from unittest import mock


class Snapshot:
    id = "board-1"

    def to_dict(self):
        return {"type": "board", "name": "Board", "parentId": None}


class Nodes:
    def stream(self):
        return [Snapshot()]


class Database:
    def collection(self, name):
        assert name == "nodes"
        return Nodes()


def test_deferred_tree_skips_ad_cache_refresh_and_marks_count_unknown(monkeypatch):
    monkeypatch.setattr(store, "db", lambda: Database())
    monkeypatch.setattr(store, "board_counts", lambda: (_ for _ in ()).throw(AssertionError("blocking refresh")))

    nodes = store.list_nodes(defer_counts=True)

    assert nodes[0]["id"] == "board-1"
    assert nodes[0]["count"] is None


def test_normal_tree_still_returns_fresh_board_counts(monkeypatch):
    monkeypatch.setattr(store, "db", lambda: Database())
    monkeypatch.setattr(store, "board_counts", lambda: {"board-1": 37})

    nodes = store.list_nodes()

    assert nodes[0]["count"] == 37


def test_scoped_counts_return_only_active_requested_boards(monkeypatch):
    class NodeSnapshot:
        def __init__(self, identity, data):
            self.id, self.data, self.exists = identity, data, data is not None

        def to_dict(self):
            return self.data

    class ScopedDatabase(Database):
        def get_all(self, refs):
            assert [ref.id for ref in refs] == ["board-1", "deleted", "orphan"]
            return [
                NodeSnapshot("board-1", {"type": "board"}),
                NodeSnapshot("deleted", {"type": "board", "deleted": True}),
                NodeSnapshot("orphan", None),
            ]

        def collection(self, name):
            assert name == "nodes"
            db = self

            class Collection:
                def document(self, identity):
                    return type("Ref", (), {"id": identity})()

            return Collection()

    monkeypatch.setattr(store, "db", lambda: ScopedDatabase())
    monkeypatch.setattr(store.cache, "refresh", lambda: None)
    monkeypatch.setattr(store.cache, "values", lambda: [{"boardIds": ["board-1", "deleted", "orphan"]}])

    assert store.board_counts(["board-1", "deleted", "orphan", "board-1"]) == {"board-1": 1}


def test_counts_view_and_legacy_alias_share_auth_and_scoping():
    client = main.app.test_client()
    headers = {"Authorization": "Bearer token"}
    with mock.patch("advault.auth.check_token", return_value={"uid": "user-1", "email": "u@example.com"}), \
            mock.patch.object(store, "board_counts", return_value={"board-1": 7}) as counts:
        tree_view = client.get("/api/tree?view=counts&id=board-1", headers=headers)
        legacy_route = client.get("/api/tree/counts?id=board-1", headers=headers)

    assert tree_view.status_code == legacy_route.status_code == 200
    assert tree_view.json == legacy_route.json == {"counts": {"board-1": 7}}
    assert counts.call_args_list == [mock.call(["board-1"]), mock.call(["board-1"])]


def test_counts_view_still_requires_auth_and_rejects_unbounded_ids():
    client = main.app.test_client()
    assert client.get("/api/tree?view=counts&id=board-1").status_code == 401
    with mock.patch("advault.auth.check_token", return_value={"uid": "user-1", "email": "u@example.com"}):
        response = client.get("/api/tree?view=counts&" + "&".join("id=b%d" % i for i in range(101)),
                              headers={"Authorization": "Bearer token"})
    assert response.status_code == 400
