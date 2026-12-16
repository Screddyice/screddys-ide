import unittest, runpy, json
from pathlib import Path
from tempfile import TemporaryDirectory

api = runpy.run_path(str(Path(__file__).with_name("local_output.py")))


class TestOutput(unittest.TestCase):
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
