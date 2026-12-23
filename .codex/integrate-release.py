"""Integrate one reviewed EyPc worktree milestone. Invoked by the release owner, never by Build."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT.parents[2] / "czz/CzzProj/CodeNote/AiRef/VibePractice/Skills/global/manage-worktree-task/scripts/worktree_task.py"


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def git(*args, cwd=ROOT):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()


def clean(path, branch, head):
    require(git("symbolic-ref", "HEAD", cwd=path) == "refs/heads/" + branch, "wrong checkout")
    require(git("rev-parse", "HEAD", cwd=path) == head, branch + " changed since review")
    require(not git("status", "--porcelain", "-uall", "--ignore-submodules=none", cwd=path),
            branch + " has uncommitted changes")
    git_dir = Path(git("rev-parse", "--absolute-git-dir", cwd=path))
    require(not any((git_dir / name).exists() for name in (
        "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"
    )), branch + " has a pending Git operation")


def gate(args, phase, apply=False):
    cmd = [sys.executable, "-B", str(GATE), "gate", "--repo", str(ROOT),
           "--task-id", args.branch.split("/")[1], "--action", "integrate", "--main-accepted",
           "--source-branch", args.branch, "--phase", phase]
    result = subprocess.run(cmd + (["--apply"] if apply else []), text=True, capture_output=True)
    require(result.returncode == 0, result.stdout.strip() or result.stderr.strip())
    data = json.loads(result.stdout)
    require(data["source_head"] == data["verified_head"] == args.source, "verified source changed")
    if phase == "before":
        require(data["status"] == "allowed" and data["target_head"] == args.main, "review is stale")
    else:
        require(data["status"] == "integrated" and data["target_contains_verified_head"],
                "main does not contain verified source")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("branch", help="one reviewed worktree branch")
    parser.add_argument("source", help="verified full source commit")
    parser.add_argument("main", help="reviewed full main commit")
    parser.add_argument("--apply", action="store_true", help="merge after the main task accepts this pair")
    args = parser.parse_args()
    require(re.fullmatch(r"(codex|claude|cursor|cloud|group)/\d{6}-[a-z0-9-]+", args.branch), "bad branch")
    require(all(re.fullmatch("[0-9a-f]{40}", sha) for sha in (args.source, args.main)), "full SHA required")
    require(not any(key in os.environ for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
                "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY")), "use the main checkout environment")
    require((ROOT / ".git").is_dir() and Path(git("rev-parse", "--show-toplevel")) == ROOT,
            "run the main checkout's release helper")
    clean(ROOT, "main", args.main)
    source_path = git("for-each-ref", "--format=%(worktreepath)", "refs/heads/" + args.branch)
    require(source_path and "\n" not in source_path, "one live source checkout required")
    child = Path(source_path)
    clean(child, args.branch, args.source)
    remote = git("ls-remote", "--exit-code", "--refs", "origin", "refs/heads/main").split()[0]
    git("merge-base", "--is-ancestor", remote, args.main)
    mode = gate(args, "before")["mode"]
    require(mode in ("fast-forward", "merge-preserve"), "unexpected integration mode")
    # Preflight conflicts without modifying the index or the working tree.
    tree = git("merge-tree", "--write-tree", args.main, args.source)
    if not args.apply:
        print(json.dumps(dict(status="preview", mode=mode, tree=tree)))
        return
    gate(args, "before", apply=True)
    clean(child, args.branch, args.source)
    clean(ROOT, "main", args.main)
    git("merge", "--ff-only" if mode == "fast-forward" else "--no-ff", "--no-squash",
        "--no-edit", "--no-autostash", "--no-overwrite-ignore", args.source)
    result = git("rev-parse", "HEAD")
    if mode == "fast-forward":
        require(result == args.source, "unexpected fast-forward")
    else:
        require(git("show", "-s", "--format=%P", "HEAD").split() == [args.main, args.source],
                "unexpected merge parents")
    require(git("rev-parse", "HEAD^{tree}") == tree, "merged tree differs from preview")
    clean(child, args.branch, args.source)
    clean(ROOT, "main", result)
    require(gate(args, "after", apply=True)["target_head"] == result, "main changed after merge")
    print(json.dumps(dict(status="integrated", mode=mode, main=result, source=args.source)))


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit("Integration stopped at git " + error.cmd[1] + ". Check refs and worktree state.") from error
