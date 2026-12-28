import unittest, runpy, json, os, hashlib
from pathlib import Path
from tempfile import TemporaryDirectory

api = runpy.run_path(str(Path(__file__).with_name("local_output.py")))


class TestOutput(unittest.TestCase):
    def test_session_keyed_samples_for_parallel_fallback(self):
        with TemporaryDirectory() as d:
            session = "12345678-1234-1234-1234-123456789abc"
            p = Path(d) / (session + ".jsonl")
            p.write_text(json.dumps(dict(
                timestamp="1970-01-01T00:01:41Z",
                type="assistant", sessionId=session,
                message=dict(id="m", usage=dict(output_tokens=300)),
            )) + "\n")
            reader = api["LocalOutput"]()
            reader.sample([p], 102)
            key = "claude:" + hashlib.sha256(session.encode()).hexdigest()
            self.assertEqual(reader.session_rates(102), [{"at": 102, "rate": 10, "session": key}])

    def test_parallel(self):
        with TemporaryDirectory() as d:
            folder = Path(d)
            one, two = folder / "a.jsonl", folder / "b.jsonl"

            def append(path, n):
                with path.open("a") as f:
                    print(
                        json.dumps(
                            dict(
                                timestamp="1970-01-01T00:01:41Z",
                                payload=dict(
                                    type="token_count",
                                    info=dict(total_token_usage=dict(output_tokens=n)),
                                ),
                            )
                        ),
                        file=f,
                    )

            append(one, 1000)
            append(two, 1000)
            reader = api["LocalOutput"]()
            self.assertEqual(reader.sample([one, two], 100), 0)
            append(one, 1300)
            append(two, 1600)
            append(two, 1600)
            self.assertEqual(reader.sample([one, two, one], 102), 30)
            self.assertEqual(reader.sample([one, two], 104), 30)
            self.assertEqual(reader.sample([one, two], 132), 0)
            append(one, 2200)
            self.assertEqual(reader.sample([one], 200), 0)

    def test_claude_and_delayed_poll(self):
        with TemporaryDirectory() as d:
            p = Path(d) / "sample.jsonl"
            p.write_text("{}\n")
            reader = api["LocalOutput"]()
            reader.sample([p], 100)
            with p.open("a") as f:
                for n in [300, 300, 450]:
                    print(
                        json.dumps(
                            dict(
                                timestamp="1970-01-01T00:01:45Z",
                                type="assistant",
                                message=dict(id="same", usage=dict(output_tokens=n)),
                            )
                        ),
                        file=f,
                    )
            self.assertEqual(reader.sample([p], 113), 15)
            self.assertEqual(reader.sample([p], 136), 0)

    def test_stall_keeps_counting(self):
        """A busy Mac can hold the sampler for over 30 s. Its next reading still counts."""
        with TemporaryDirectory() as d:
            p = Path(d) / "sample.jsonl"
            p.write_text("{}\n")
            reader = api["LocalOutput"]()
            reader.sample([p], 100)
            with p.open("a") as f:
                print(
                    json.dumps(
                        dict(
                            timestamp="1970-01-01T00:02:15Z",
                            type="assistant",
                            message=dict(id="one", usage=dict(output_tokens=600)),
                        )
                    ),
                    file=f,
                )
            self.assertEqual(reader.sample([p], 140), 20)

    def test_reply_already_written_when_found(self):
        """A quiet chat leaves the list, so its next reply is there before the reader is."""
        with TemporaryDirectory() as d:
            p, other = Path(d) / "sample.jsonl", Path(d) / "other.jsonl"
            other.write_text("{}\n")

            def reply(name, stamp, n):
                with p.open("a") as f:
                    print(
                        json.dumps(
                            dict(
                                timestamp=f"1970-01-01T00:{stamp}Z",
                                type="assistant",
                                message=dict(id=name, usage=dict(output_tokens=n)),
                            )
                        ),
                        file=f,
                    )

            reply("one", "01:40", 300)
            reader = api["LocalOutput"]()
            self.assertEqual(reader.sample([p], 101), 10)
            self.assertEqual(reader.sample([other], 102), 10)
            self.assertEqual(reader.sample([p], 103), 10)
            self.assertEqual(reader.sample([other], 200), 0)
            reply("two", "05:00", 600)
            self.assertEqual(reader.sample([p], 301), 20)
            self.assertEqual(reader.sample([p], 303), 20)

    def test_subagents_count_while_parent_waits(self):
        with TemporaryDirectory() as d:
            parent = Path(d) / "session.jsonl"
            parent.write_text("{}\n")
            nested = Path(d) / "session/subagents/workflows/wf_1"
            nested.mkdir(parents=True)
            fresh = [nested.parent.parent / "agent-a.jsonl", nested / "agent-b.jsonl"]
            for p in fresh:
                p.write_text("{}\n")
                os.utime(p, (1000, 1000))
            old = nested / "agent-old.jsonl"
            old.write_text("{}\n")
            os.utime(old, (800, 800))
            (nested / "journal.jsonl").write_text("{}\n")
            found = api["subagent_files"](parent, 1010)
            self.assertEqual(sorted(found), sorted(fresh))
            self.assertEqual(api["subagent_files"](Path(d) / "none.jsonl", 1010), {})


if __name__ == "__main__":
    unittest.main()
