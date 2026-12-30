# dev_mmaTrainer_agent

MMA トレーナーと選手のためのコーチングアプリと、その判断を支援する Claude Code のスキル群を置くリポジトリ。

## アプリ

朝にプランを届け、体調と結果をたずね、週次相談を用意する。Node.js 24 以上で動く。架空の選手で試すコマンドは次のとおり。

```
cd app
npm run demo
```

- 使い方: `app/README.md`
- 体験の設計: `docs/APP_DESIGN.md`

## スキル

- 要求: `REQUIREMENTS.md`
- 設計上の確定事項: `docs/DECISIONS.md`
- スキル雛形: `.claude/skills/_template/SKILL.md`
- 実装済みスキル: `.claude/skills/`（`_template` 以外）

使い方: このリポジトリを Claude Code で開くと `.claude/skills/` 配下のスキルが自動で読み込まれる。`/skill-name` で明示的に呼ぶか、依頼内容に応じて Claude が自動で選ぶ。

## スキルの検証

`scripts/validate_skills.py` は `.claude/skills/*/SKILL.md` について次の項目を検査する。違反があれば、ファイル名と理由をすべて表示して終了コード 1 で終わる。

- frontmatter がある。
- `name` が英小文字・数字・ハイフンだけで書かれ、ディレクトリ名と一致する。`_template` の `name` だけは `skill-name` とする。
- `description` が空でない。
- ファイルが UTF-8 で書かれ、500 行以内である。

検証スクリプトと、そのテストを実行するコマンドは次のとおり。

```
python3 scripts/validate_skills.py
python3 -m unittest discover -s scripts -p 'test_*.py'
```

CI（`.github/workflows/validate.yml`）は push と pull_request のたびに同じコマンドを実行する。
