"""merge-queue.py の試験。ネットワークを使わず、メモリの中の偽の GitHub に対して動かす。

    python scripts/test/merge-queue.test.py
"""

import importlib.util
import unittest
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("merge_queue", HERE.parent / "merge-queue.py")
mq = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mq)


class FakeGitHub:
    """コミットは「含んでいるコミットの集合」で表す。取り込み済みかどうかはその包含で決まる。"""

    def __init__(self):
        self.prs, self.events, self.comments, self.checks, self.labels = {}, {}, [], {}, []
        self.commits = {"c0": {"c0"}}
        self.tips = {"main": "c0", "dev": "c0"}
        self.clock = 0
        self.conflict = set()
        self.messages = {}
        self.before_merge = None

    def commit(self, *parents):
        sha = f"c{len(self.commits)}"
        self.commits[sha] = {sha}.union(*(self.commits[p] for p in parents))
        return sha

    def pr(self, n, base="main", session=None, draft=False, ci="success"):
        sha = self.commit(self.tips[base])
        self.prs[n] = {"number": n, "title": f"PR {n}", "state": "open", "draft": draft, "labels": [], "mergeable": True,
                       "body": f"https://claude.ai/code/session_{session or n}", "base": {"ref": base}, "head": {"sha": sha, "ref": f"b{n}"}}
        self.events[n] = []
        self.set_ci(n, ci)

    def set_ci(self, n, conclusion, name="test"):
        self.checks.setdefault(self.prs[n]["head"]["sha"], []).append(
            {"name": name, "status": "completed" if conclusion else "in_progress", "conclusion": conclusion})

    def __call__(self, method, path, body=None):
        u = urlsplit(path)
        query = {k: v[0] for k, v in parse_qs(u.query).items()}
        parts = unquote(u.path).split("/")[3:]
        if method == "GET":
            got = self.read(parts, query)
            if isinstance(got, list):
                size, page = int(query.get("per_page", 30)), int(query.get("page", 1))
                return [dict(x) for x in got[(page - 1) * size: page * size]]
            return dict(got)
        return self.write(method, parts, body)

    def read(self, parts, query):
        if parts == ["pulls"]:
            return [p for p in self.prs.values() if p["state"] == "open" and query.get("base") in (None, p["base"]["ref"])]
        if parts[0] == "pulls" and parts[2:] == ["commits"]:
            return [{"commit": {"message": m}} for m in self.messages.get(int(parts[1]), [])]
        if parts[0] == "pulls":
            return self.prs[int(parts[1])]
        if parts[0] == "issues":
            return self.events[int(parts[1])]
        if parts == ["labels"]:
            return self.labels
        if parts[0] == "git":
            return {"object": {"sha": self.tips["/".join(parts[3:])]}}
        if parts[0] == "compare":
            a, b = parts[1].split("...")
            return {"behind_by": len(self.commits[a] - self.commits[b])}
        if parts[2] == "check-runs":
            return {"check_runs": self.checks.get(parts[1], [])}
        return {"statuses": []}

    def write(self, method, parts, body):
        if parts == ["labels"]:
            self.labels.append({"name": body["name"]})
            return None
        n = int(parts[1])
        p = self.prs[n]
        if parts[2] == "labels" and method == "POST":
            self.clock += 1
            p["labels"] = [{"name": mq.LABEL}]
            self.events[n].append({"id": self.clock, "event": "labeled", "label": {"name": mq.LABEL}, "created_at": "2027-01-01T00:00:00Z"})
        elif parts[2] == "labels":
            p["labels"] = []
        elif parts[2] == "comments":
            self.comments.append((n, body["body"]))
        elif parts[2] == "update-branch":
            if n in self.conflict:
                raise mq.QueueError("HTTP 422: merge conflict")
            p["head"] = {"ref": p["head"]["ref"], "sha": self.commit(p["head"]["sha"], self.tips[p["base"]["ref"]])}
        elif parts[2] == "merge":
            assert body["sha"] == p["head"]["sha"]
            p["state"] = "closed"
            self.tips[p["base"]["ref"]] = self.commit(p["head"]["sha"], self.tips[p["base"]["ref"]])
            return {"sha": self.tips[p["base"]["ref"]]}
        return None


class MergeQueueTest(unittest.TestCase):
    def setUp(self):
        self.gh = FakeGitHub()
        self.q = mq.Queue("o/r", self.gh, sleep=lambda _: None)

    def stops(self, code, text, fn, *args, **kw):
        with self.assertRaises(mq.QueueError) as c:
            fn(*args, **kw)
        self.assertEqual(c.exception.code, code)
        self.assertIn(text, str(c.exception))

    def join(self, *numbers):
        for n in numbers:
            self.gh.pr(n)
        for n in numbers:
            self.q.join(n)

    def test_order_is_join_order_not_pr_number(self):
        self.gh.pr(1), self.gh.pr(2)
        self.assertIn("先頭", self.q.join(2))
        self.assertIn("2 番目", self.q.join(1))

    def test_rejoin_keeps_place_but_leave_and_join_goes_last(self):
        self.join(1, 2)
        self.assertIn("先頭", self.q.join(1))
        self.q.leave(1)
        self.assertIn("2 番目", self.q.join(1))

    def test_each_base_has_its_own_line(self):
        self.gh.pr(1), self.gh.pr(2, base="dev")
        self.q.join(1)
        self.assertIn("dev の列の先頭", self.q.join(2))

    def test_one_entry_per_chat(self):
        self.gh.pr(1, session="A"), self.gh.pr(2, session="A"), self.gh.pr(3, base="dev", session="A")
        self.q.join(1)
        self.stops(1, "もう #1", self.q.join, 2)
        self.q.join(3)  # 列が違えば並べる

    def test_chat_is_read_from_commits_when_body_has_none(self):
        """本文に番号の無い PR が先頭になり、担当のチャットを起こせなかった（microgit #118）。"""
        url = "Claude-Session: https://claude.ai/code/session_"
        for n in (1, 2, 3):
            self.gh.pr(n)
        self.gh.prs[2]["body"] = None
        self.gh.prs[3]["body"] = ""
        self.gh.messages = {2: ["a\n\n" + url + "old", "b\n\n" + url + "new", "印の無いコミット"], 3: ["c\n\n" + url + "new"]}
        self.q.join(1)
        self.q.join(2)
        with self.assertRaises(mq.QueueError):
            self.q.join(3)
        self.assertIn("session_new", self.q.leave(1))

    def test_draft_cannot_join(self):
        self.gh.pr(1, draft=True)
        self.stops(1, "下書き", self.q.join, 1)

    def test_join_waits_for_finished_ci(self):
        self.gh.pr(1, ci=None), self.gh.pr(2, ci="failure"), self.gh.pr(3)
        self.stops(mq.NOT_YET, "待っています", self.q.join, 1)
        self.stops(mq.NOT_YET, "落ちています", self.q.join, 2)
        self.gh.checks.clear()
        self.assertIn("先頭", self.q.join(3))  # CI が 1 つも無い PR は並べる

    def test_ci_rerun_does_not_lose_place(self):
        self.join(1, 2)
        self.gh.set_ci(1, None, "again")
        self.assertIn("先頭", self.q.join(1))

    def test_only_head_merges_and_next_must_update(self):
        self.join(1, 2)
        self.stops(mq.NOT_YET, "2 番目", self.q.merge, 2)
        self.stops(mq.NOT_YET, "先頭になってから", self.q.update, 2)
        said = self.q.merge(1)
        self.assertIn("次の先頭は #2", said)
        self.assertIn("session_2", said)
        self.assertEqual([n for n, _ in self.gh.comments], [2])
        self.stops(mq.NOT_YET, "取り込んでいません", self.q.merge, 2)
        self.q.update(2)
        self.stops(mq.NOT_YET, "通った CI が 1 つも", self.q.merge, 2)  # 取り込んだ後のコミットの CI を待つ
        self.gh.set_ci(2, "success")
        self.assertIn("列は空", self.q.merge(2))

    def test_not_joined_cannot_merge(self):
        self.gh.pr(1)
        self.stops(1, "並んでいません", self.q.merge, 1)

    def test_ci(self):
        self.join(1)
        self.gh.set_ci(1, None, "slow")
        self.stops(mq.NOT_YET, "待っています: slow", self.q.gate, 1)
        self.gh.set_ci(1, "failure", "lint")
        self.stops(mq.NOT_YET, "落ちています: lint", self.q.gate, 1, no_ci=True)

    def test_cancelled_duplicate_run_is_ignored(self):
        self.join(1)
        self.gh.set_ci(1, "cancelled")
        self.q.gate(1)
        self.gh.set_ci(1, "cancelled", "other")
        self.stops(mq.NOT_YET, "other", self.q.gate, 1)

    def test_no_ci_needs_flag(self):
        self.join(1)
        self.gh.checks.clear()
        self.stops(mq.NOT_YET, "--no-ci", self.q.gate, 1)
        self.q.gate(1, no_ci=True)

    def test_base_moving_during_check_stops_merge(self):
        self.join(1)
        gate = self.q.gate

        def moved(*a):
            got = gate(*a)
            self.gh.tips["main"] = self.gh.commit("c0")
            return got
        self.q.gate = moved
        self.stops(mq.NOT_YET, "変わりました", self.q.merge, 1)
        self.assertEqual(self.gh.prs[1]["state"], "open")

    def test_conflict_tells_what_to_do(self):
        self.join(1, 2)
        self.q.merge(1)
        self.gh.conflict.add(2)
        self.stops(mq.CONFLICT, "git merge origin/main", self.q.update, 2)
        self.stops(mq.CONFLICT, "git push origin b2", self.q.update, 2)

    def test_other_update_failure_is_not_reported_as_conflict(self):
        self.join(1, 2)
        self.q.merge(1)
        real = self.q.api

        def down(method, path, body=None):
            if path.endswith("update-branch"):
                raise mq.QueueError("HTTP 502")
            return real(method, path, body)
        self.q.api = down
        self.stops(1, "502", self.q.update, 2)

    def test_closed_pr_drops_out_and_leave_calls_next(self):
        self.join(1, 2, 3)
        self.gh.prs[1]["state"] = "closed"
        self.assertEqual([p["number"] for p in self.q.line("main")], [2, 3])
        self.assertIn("次の先頭は #3", self.q.leave(2))

    def test_more_than_one_page(self):
        for n in range(1, 131):
            self.gh.pr(n)
        self.q.join(1), self.q.join(130)
        self.assertEqual([p["number"] for p in self.q.line("main")], [1, 130])


if __name__ == "__main__":
    unittest.main()
