import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("validate_skills.py")


def skill(name="demo", description="説明"):
    return f"---\nname: {name}\ndescription: {description}\n---\n"


class ValidateSkillsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def write(self, content, directory="demo"):
        path = self.root / ".claude/skills" / directory / "SKILL.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content if isinstance(content, bytes) else content.encode())

    def run_script(self, *args):
        return subprocess.run(
            [sys.executable, SCRIPT, *args],
            cwd=self.root,
            capture_output=True,
            encoding="utf-8",
        )

    def assert_passes(self, directory="demo"):
        result = self.run_script(self.root)
        self.assertEqual(result.returncode, 0, result)
        self.assertIn(f".claude/skills/{directory}/SKILL.md", result.stdout)

    def assert_fails(self, *expected):
        result = self.run_script(self.root)
        self.assertEqual(result.returncode, 1, result)
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), len(expected), result)
        for line, (directory, reason) in zip(lines, expected):
            path, _, actual = line.partition(": ")
            self.assertEqual(path, f".claude/skills/{directory}/SKILL.md")
            self.assertIn(reason, actual)

    def test_valid_skill_passes(self):
        cases = {
            "plain": skill(),
            "quoted, then comment": skill('"demo" # "note"', "'説明' # note"),
            "unquoted, then comment": skill("demo # note"),
            "continuation lines": skill(description="\n  説明"),
            "folded": skill(description=">-\n  一行目\n  二行目"),
            "comment text in a block": skill(description=">\n  # 見出し"),
            "key text in a block": skill(description="|2+ # note\n  name: other"),
            "byte order mark": "\ufeff" + skill(),
        }
        for label, content in cases.items():
            with self.subTest(label):
                self.write(content)
                self.assert_passes()

    def test_name_must_equal_directory(self):
        self.write(skill("other"))
        self.assert_fails(("demo", "must be 'demo'"))

    def test_name_characters(self):
        self.write(skill("bad_name"), "bad_name")
        self.assert_fails(("bad_name", "[a-z0-9-]+"))

    def test_missing_name(self):
        self.write("---\ndescription: 説明\n---\n")
        self.assert_fails(("demo", "missing or empty name"))

    def test_missing_description(self):
        self.write("---\nname: demo\n---\n")
        self.assert_fails(("demo", "missing or empty description"))

    def test_empty_description(self):
        for description in ("", '""', "' '", "# 未記入", ">-", "|2+ # note\n\n"):
            with self.subTest(description):
                self.write(skill(description=description))
                self.assert_fails(("demo", "missing or empty description"))

    def test_line_limit(self):
        filler = 500 - skill().count("\n")
        self.write(skill() + "本文\u2028続き\n" * filler)
        self.assert_passes()
        self.write(skill() + "本文\n" * filler + "501 行目")
        self.assert_fails(("demo", "501 lines"))

    def test_missing_frontmatter(self):
        for content in ("# 本文\n", "name: demo\n---\n", "---\nname: demo\n"):
            with self.subTest(content):
                self.write(content)
                self.assert_fails(("demo", "missing frontmatter"))

    def test_undecodable_file(self):
        self.write(skill().encode("shift_jis"))
        self.assert_fails(("demo", "not valid UTF-8"))

    def test_only_template_may_use_the_placeholder_name(self):
        self.write(skill("skill-name"), "_template")
        self.assert_passes("_template")
        self.write(skill("skill-name"))
        self.assert_fails(("demo", "must be 'demo'"))

    def test_all_violations_are_reported(self):
        self.write("---\nname: Bad\n---\n" + "\n" * 500, "alpha")
        self.write(skill("alpha"), "beta")
        self.assert_fails(
            ("alpha", "503 lines"),
            ("alpha", "[a-z0-9-]+"),
            ("alpha", "must be 'alpha'"),
            ("alpha", "missing or empty description"),
            ("beta", "must be 'beta'"),
        )

    def test_no_skills_found_fails(self):
        result = self.run_script(self.root)
        self.assertEqual(result.returncode, 1, result)
        self.assertIn("no SKILL.md found", result.stdout)

    def test_repository_passes_without_arguments(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result)
        self.assertIn(".claude/skills/_template/SKILL.md", result.stdout)


if __name__ == "__main__":
    unittest.main()
