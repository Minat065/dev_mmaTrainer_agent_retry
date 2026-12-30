import argparse
import re
import sys
from pathlib import Path

MAX_LINES = 500
PLACEHOLDER_NAMES = {"_template": "skill-name"}

NAME = re.compile(r"[a-z0-9-]+")
KEY_LINE = re.compile(r"([^ \t#][^:]*?)[ \t]*:(?:[ \t]+(.*))?")
BLOCK_HEADER = re.compile(r"[>|](?:[+-][1-9]?|[1-9][+-]?)?(?:[ \t]+#.*)?")
QUOTED = re.compile(r"""(["'])(.*?)\1(?:[ \t]+#.*)?""")
COMMENT = re.compile(r"(?:^|[ \t])#.*")


def parse_scalar(lines):
    header, *body = lines
    if BLOCK_HEADER.fullmatch(header):
        return (" " if header[0] == ">" else "\n").join(body).strip()
    if quoted := QUOTED.fullmatch(" ".join(lines).strip()):
        return quoted[2]
    return " ".join(COMMENT.sub("", line) for line in lines).strip()


def parse_frontmatter(text):
    first, *rest = [line.rstrip() for line in text.split("\n")]
    if first != "---" or "---" not in rest:
        return None
    fields, current = {}, []
    for line in rest[: rest.index("---")]:
        if match := KEY_LINE.fullmatch(line):
            current = fields[match[1]] = [match[2] or ""]
        elif not line or line[0] in " \t":
            current.append(line.strip())
    return {key: parse_scalar(lines) for key, lines in fields.items()}


def validate_skill(path):
    try:
        text = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        return ["not valid UTF-8"]

    reasons = []
    line_count = len(text.removesuffix("\n").split("\n"))
    if line_count > MAX_LINES:
        reasons.append(f"{line_count} lines, the limit is {MAX_LINES}")

    fields = parse_frontmatter(text)
    if fields is None:
        return [*reasons, "missing frontmatter between opening and closing ---"]

    name = fields.get("name")
    expected = PLACEHOLDER_NAMES.get(path.parent.name, path.parent.name)
    if not name:
        reasons.append("missing or empty name")
    else:
        if not NAME.fullmatch(name):
            reasons.append(f"name {name!r} must match {NAME.pattern}")
        if name != expected:
            reasons.append(f"name {name!r} must be {expected!r}")
    if not fields.get("description", "").strip():
        reasons.append("missing or empty description")
    return reasons


def main():
    parser = argparse.ArgumentParser(description="Check .claude/skills/*/SKILL.md")
    parser.add_argument(
        "root", nargs="?", type=Path, default=Path(__file__).resolve().parent.parent
    )
    root = parser.parse_args().root

    paths = sorted(root.glob(".claude/skills/*/SKILL.md"))
    if not paths:
        print(f"no SKILL.md found under {root / '.claude/skills'}")
        return 1

    violations = [
        f"{path.relative_to(root)}: {reason}"
        for path in paths
        for reason in validate_skill(path)
    ]
    if violations:
        print("\n".join(violations))
        return 1

    for path in paths:
        print(f"ok {path.relative_to(root)}")
    print(f"checked: {len(paths)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
