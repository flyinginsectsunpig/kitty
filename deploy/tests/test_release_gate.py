"""The two scripts that guard a release in images.yml: check-release.py (every check on the commit passed) and
promote-v2.sh (the staged charts go out in the same commit as the image tag). Offline: a fake GitHub API and throwaway
git repositories."""

import importlib.util
import shutil
import subprocess
import urllib.error
import urllib.request

import pytest

from helpers import REPO
from test_commit_image_tag import commit, git

spec = importlib.util.spec_from_file_location("check_release", REPO / "deploy" / "k3s" / "check-release.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

SHA = "a" * 40
OWN_RUN = 1
CODEQL, DEPLOY, WEB, IMAGES = (f".github/workflows/{n}.yml" for n in ("codeql", "deploy", "web", "images"))


# ---------- check-release.py


def workflow_run(path, conclusion="success", status="completed", **changes):
    return {"id": 2, "path": path, "status": status, "conclusion": conclusion, "head_sha": SHA, "event": "push",
            "head_branch": "main", **changes}  # fmt: skip


OWN = workflow_run(IMAGES, None, "in_progress", id=OWN_RUN)


def compared(*messages, status="ahead", total=None):
    return {"status": status, "total_commits": len(messages) if total is None else total,
            "commits": [{"commit": {"message": m}} for m in messages]}  # fmt: skip


class FakeGitHub:
    """Answers each poll with the next list of runs (the last one from then on); an exception is raised instead."""

    def __init__(self, *polls, main=None):
        self.polls = list(polls)
        self.main = main or compared(status="identical")
        self.now = 0

    def fetch(self, path, **query):
        if path == f"/compare/{SHA}...main":
            return self.main
        assert path == "/actions/runs"
        assert (query["head_sha"], query["event"], query["branch"]) == (SHA, "push", "main")
        runs = self.polls.pop(0) if len(self.polls) > 1 else self.polls[0]
        if isinstance(runs, Exception):
            raise runs
        return {"total_count": len(runs), "workflow_runs": runs}

    def sleep(self, seconds):
        self.now += seconds

    def check(self, *required):
        gate.wait_for_checks(self.fetch, SHA, OWN_RUN, set(required or [CODEQL]), clock=lambda: self.now, sleep=self.sleep)


def http_error(code):
    return urllib.error.HTTPError("https://api.test", code, "nope", None, None)


def test_passes_when_every_other_workflow_succeeded():
    api = FakeGitHub([OWN, workflow_run(CODEQL), workflow_run(DEPLOY), workflow_run(WEB)])
    api.check(CODEQL, DEPLOY)
    assert api.now == 0  # its own unfinished run isn't waited for


def test_reads_a_workflow_path_with_a_ref():
    FakeGitHub([workflow_run(f"{CODEQL}@main")]).check()


@pytest.mark.parametrize("path", [CODEQL, WEB])
@pytest.mark.parametrize("conclusion", ["failure", "cancelled", "timed_out", "skipped", "neutral", "stale", None])
def test_blocks_at_once_on_anything_but_success(path, conclusion):
    api = FakeGitHub([workflow_run(CODEQL), workflow_run(path, conclusion)])
    with pytest.raises(gate.Blocked, match=path):
        api.check()
    assert api.now == 0


def test_waits_for_a_run_to_appear_and_finish():
    api = FakeGitHub([OWN], [workflow_run(CODEQL, None, "queued")], [workflow_run(CODEQL, None, "in_progress")],
                     [workflow_run(CODEQL)])  # fmt: skip
    api.check()
    assert api.now == 3 * gate.POLL_SECONDS


@pytest.mark.parametrize("runs", [
    [workflow_run(CODEQL)],  # deploy.yml never appears
    [workflow_run(CODEQL), workflow_run(DEPLOY, None, "in_progress")],
    [workflow_run(CODEQL), workflow_run(DEPLOY, head_sha="b" * 40)],
    [workflow_run(CODEQL), workflow_run(DEPLOY, event="pull_request")],
    [workflow_run(CODEQL), workflow_run(DEPLOY, head_branch="other")],
])  # fmt: skip
def test_the_wait_for_a_required_workflow_is_bounded(runs):
    api = FakeGitHub(runs)
    with pytest.raises(gate.Blocked, match="timed out.*deploy.yml"):
        api.check(CODEQL, DEPLOY)
    assert gate.WAIT_SECONDS <= api.now <= gate.WAIT_SECONDS + gate.POLL_SECONDS


def test_tag_commits_on_top_do_not_make_it_stale():
    FakeGitHub([workflow_run(CODEQL)], main=compared("chore(deploy): images sha-0000000 [skip ci]")).check()


@pytest.mark.parametrize("main", [
    compared("feat: newer"),
    compared("chore(deploy): images sha-0000000 [skip ci]", "feat: newer"),
    compared("chore(deploy): images sha-0000000 [skip ci]", total=2),  # a commit it wasn't shown
    compared(status="diverged"),
    compared(status="behind"),
])  # fmt: skip
def test_blocks_when_main_has_moved_on(main):
    with pytest.raises(gate.Blocked, match="moved on"):
        FakeGitHub([workflow_run(CODEQL)], main=main).check()


def test_blocks_when_it_cannot_see_every_run():
    def fetch(path, **query):
        return {"total_count": 2, "workflow_runs": [workflow_run(CODEQL)]}

    with pytest.raises(gate.Blocked, match="can't check them all"):
        gate.unfinished(fetch, SHA, OWN_RUN, {CODEQL})


def test_api_trouble_is_retried_but_never_passes():
    FakeGitHub(http_error(502), urllib.error.URLError("down"), TimeoutError(), [workflow_run(CODEQL)]).check()
    with pytest.raises(gate.Blocked, match="timed out"):
        FakeGitHub(http_error(502)).check()


@pytest.mark.parametrize("code", [401, 403, 404])
def test_a_refused_request_blocks_at_once(code):
    api = FakeGitHub(http_error(code))
    with pytest.raises(gate.Blocked, match=str(code)):
        api.check()
    assert api.now == 0


def test_the_token_never_follows_a_redirect(monkeypatch):
    sent = []

    def urlopen(request, timeout):
        sent.append(request)
        raise TimeoutError

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    with pytest.raises(TimeoutError):
        gate.github("https://api.test/repos/o/r", "s3cret")("/actions/runs", event="push")
    (request,) = sent
    assert request.full_url == "https://api.test/repos/o/r/actions/runs?event=push"
    assert request.unredirected_hdrs["Authorization"] == "Bearer s3cret"
    assert "Authorization" not in request.headers


@pytest.fixture
def actions_env(monkeypatch):
    for name, value in {"GH_TOKEN": "s3cret", "GITHUB_API_URL": "https://api.test", "GITHUB_REPOSITORY": "o/r",
                        "GITHUB_SHA": SHA, "GITHUB_RUN_ID": str(OWN_RUN), "GITHUB_REF": "refs/heads/main"}.items():  # fmt: skip
        monkeypatch.setenv(name, value)


@pytest.mark.parametrize("staged", [True, False])
def test_deploy_yml_is_required_only_while_charts_are_staged(monkeypatch, tmp_path, capsys, actions_env, staged):
    asked = []
    monkeypatch.setattr(gate, "PENDING", tmp_path if staged else tmp_path / "none")
    monkeypatch.setattr(gate, "wait_for_checks", lambda fetch, *args: asked.append(args))
    assert gate.main() == 0
    assert asked == [(SHA, OWN_RUN, {CODEQL, DEPLOY} if staged else {CODEQL})]
    assert "s3cret" not in "".join(capsys.readouterr())


@pytest.mark.parametrize(("name", "value"), [
    ("GH_TOKEN", ""), ("GH_TOKEN", "s3cret\n"), ("GITHUB_API_URL", "http://api.test"), ("GITHUB_REPOSITORY", "o"),
    ("GITHUB_SHA", "abc"), ("GITHUB_RUN_ID", ""), ("GITHUB_REF", "refs/heads/other"),
])  # fmt: skip
def test_a_bad_environment_blocks_without_a_request(monkeypatch, capsys, actions_env, name, value):
    monkeypatch.setenv(name, value)
    monkeypatch.setattr(gate, "wait_for_checks", lambda *args: pytest.fail("asked GitHub"))
    assert gate.main() == 1
    err = capsys.readouterr().err
    assert name in err and "s3cret" not in err


# ---------- promote-v2.sh

STAGED = ["keycloak/files/theme/kitty/login/cat.ftl", "keycloak/files/theme/kitty/login/resources/img/favicon.ico",
          "kitty-ledger/templates/deployment.yaml", "kitty-ledger/values.yaml"]  # fmt: skip
SCRIPTS = ["commit-image-tag.sh", "set-image-tag.sh", "promote-v2.sh"]
BOT = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode())


def make_repo(tmp_path, staged=STAGED):
    """A repository whose one commit is also origin/main, as deploy-tag's `git reset --hard origin/main` leaves it."""
    repo = tmp_path / "repo"
    shutil.copytree(REPO / "deploy" / "values", repo / "deploy" / "values")
    (repo / "deploy" / "k3s").mkdir()
    for s in SCRIPTS:
        shutil.copy(REPO / "deploy" / "k3s" / s, repo / "deploy" / "k3s" / s)
    write(repo / ".gitattributes", "* -text\n")  # no CRLF on Windows after a reset
    for f in STAGED:
        write(repo / "deploy" / "charts" / f, f"live {f}\n")
    for f in staged:
        write(repo / "deploy" / "pending-v2" / f, f"v2 {f}\n")
    git(repo, "init", "-q", "-b", "main")
    sha = commit(repo, "feat: code A")
    pushed(repo)
    return repo, sha


def pushed(repo):
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")


def run(repo, script, sha):
    return subprocess.run([shutil.which("bash"), f"deploy/k3s/{script}", sha], cwd=repo, capture_output=True, text=True)


def write_tag(repo, sha):
    result = run(repo, "commit-image-tag.sh", sha)
    assert result.returncode == 0, result.stderr


def live(repo):
    return [(repo / "deploy" / "charts" / f).read_bytes().decode() for f in STAGED]


def assert_refused(repo, sha):
    before = git(repo, "rev-parse", "HEAD")
    result = run(repo, "promote-v2.sh", sha)
    assert result.returncode == 1, result.stdout + result.stderr
    assert git(repo, "rev-parse", "HEAD") == before
    assert live(repo) == [f"live {f}\n" for f in STAGED]


def test_promotes_the_charts_in_the_tag_commit(tmp_path):
    repo, sha = make_repo(tmp_path)
    for _ in range(2):  # the second time as after a push that lost the race: main again, from the start
        git(repo, "reset", "-q", "--hard", "origin/main")
        write_tag(repo, sha)
        result = run(repo, "promote-v2.sh", sha)
        assert result.returncode == 0, result.stderr
        assert git(repo, "rev-parse", "HEAD^") == sha  # one commit, tag and charts together
        assert git(repo, "log", "-1", "--format=%s") == f"chore(deploy): images sha-{sha[:7]} [skip ci]"
        assert git(repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>") == f"{BOT}|{BOT}"
        assert live(repo) == [f"v2 {f}\n" for f in STAGED]
        assert git(repo, "status", "--porcelain") == ""
        changed = git(repo, "show", "--no-renames", "--name-only", "--format=", "HEAD").splitlines()
        assert set(changed) == {f"deploy/{d}/{f}" for d in ("charts", "pending-v2") for f in STAGED} | {
            f"deploy/values/production/kitty-{s}.yaml" for s in ("ledger", "web", "ai", "pulse")
        }
        assert git(repo, "ls-files", "deploy/pending-v2") == ""


def test_does_nothing_without_staged_files(tmp_path):
    repo, sha = make_repo(tmp_path, staged=[])
    write_tag(repo, sha)
    before = git(repo, "rev-parse", "HEAD")
    result = run(repo, "promote-v2.sh", sha)
    assert result.returncode == 0, result.stderr
    assert git(repo, "rev-parse", "HEAD") == before


@pytest.mark.parametrize("staged", [STAGED[1:], STAGED[:1], [*STAGED, "kitty-web/values.yaml"],
                                    [*STAGED[1:], "kitty-web/values.yaml"]])  # fmt: skip
def test_refuses_an_incomplete_or_unexpected_set(tmp_path, staged):
    repo, sha = make_repo(tmp_path, staged)
    write_tag(repo, sha)
    assert_refused(repo, sha)


def test_leaves_the_charts_to_a_newer_commit(tmp_path):
    repo, sha = make_repo(tmp_path)
    newer = commit(repo, "feat: code B")
    pushed(repo)
    write_tag(repo, sha)
    result = run(repo, "promote-v2.sh", sha)
    assert result.returncode == 0, result.stderr
    assert "moved on" in result.stdout
    assert git(repo, "rev-parse", "HEAD") == newer
    assert live(repo) == [f"live {f}\n" for f in STAGED]


def test_refuses_without_a_tag_commit_just_made(tmp_path):
    repo, sha = make_repo(tmp_path)
    assert_refused(repo, sha)  # no tag commit at all
    write_tag(repo, sha)
    pushed(repo)
    assert_refused(repo, sha)  # already on main: amending it would rewrite history


def test_refuses_a_dirty_working_tree(tmp_path):
    repo, sha = make_repo(tmp_path)
    write_tag(repo, sha)
    write(repo / "left-over.txt", "x")
    assert_refused(repo, sha)


def test_promote_rejects_a_bad_sha(tmp_path):
    repo, _ = make_repo(tmp_path)
    assert run(repo, "promote-v2.sh", "abc").returncode == 2


def test_the_staged_charts_are_complete():
    # deploy.yml runs this on the commit being released, so a wrong set stops it before anything becomes :latest.
    pending = REPO / "deploy" / "pending-v2"
    found = {p.relative_to(pending).as_posix() for p in pending.rglob("*") if p.is_file()}
    assert found in (set(), set(STAGED))
