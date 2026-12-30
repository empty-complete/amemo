"""The call tree of a release tag run (release.yml → its reusable workflows → theirs) is one workflow run: an
artifact name may be uploaded only once in it (actions/upload-artifact v4 refuses a second upload of the same name,
and a release that fails after PyPI is half published). Review of PR 208, R26."""
import re
import tomllib
from collections import Counter
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"


def _load(name: str) -> dict:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


def _inputs_of(workflow: dict, given: dict) -> dict:
    on = workflow.get(True) or workflow.get("on") or {}
    call = (on.get("workflow_call") or {}) if isinstance(on, dict) else {}
    defaults = {k: (v or {}).get("default") for k, v in (call.get("inputs") or {}).items()}
    return {**defaults, **given}


def _resolve(text: str, inputs: dict) -> str:
    def value(match):
        expr = match.group(1).strip()
        m = re.fullmatch(r"inputs\.([\w-]+)(?:\s*\|\|\s*'([^']*)')?", expr)
        assert m, f"cannot resolve ${{{{ {expr} }}}}"
        return inputs.get(m.group(1)) or m.group(2) or ""
    return re.sub(r"\$\{\{(.*?)\}\}", value, text)


def _uploads(name: str, given: dict | None = None) -> list[str]:
    workflow = _load(name)
    inputs = _inputs_of(workflow, given or {})
    names = []
    for job in workflow["jobs"].values():
        uses = job.get("uses", "")
        if uses.startswith("./.github/workflows/"):
            names += _uploads(uses.rsplit("/", 1)[1], {k: _resolve(str(v), inputs)
                                                       for k, v in (job.get("with") or {}).items()})
            continue
        for step in job.get("steps", []):
            if str(step.get("uses", "")).startswith("actions/upload-artifact"):
                names.append(_resolve(step["with"]["name"], inputs))
    return names


def test_a_release_run_uploads_every_artifact_name_once():
    names = _uploads("release.yml")
    assert "gate-wheels" in names
    assert [n for n, count in Counter(names).items() if count > 1] == []


def test_every_job_that_downloads_gate_wheels_gets_the_ones_of_its_own_run():
    names = _uploads("runtime.yml")
    runtime = _load("runtime.yml")
    downloads = [_resolve(step["with"]["name"], {}) for job in runtime["jobs"].values()
                 for step in job.get("steps", []) if str(step.get("uses", "")).startswith("actions/download-artifact")]
    assert set(downloads) <= set(names), (downloads, names)


def test_a_release_publishes_amemo_last():
    """amemo[web] pins amemo-web and amemo-gate of the same version: they go to PyPI first, so a failed upload never
    leaves amemo public with extras that cannot be installed (review R31, recheck N1). One upload per job: the
    publish action does not support several calls in one job (recheck F1)."""
    jobs = _load("release.yml")["jobs"]
    order = [("publish-gate", "amemo_gate-*", "plugin-channel"), ("publish-web", "amemo_web-*", "publish-gate"),
             ("publish", "amemo-*", "publish-web")]
    for name, files, after in order:
        job = jobs[name]
        assert after in job["needs"], (name, job["needs"])
        assert "plugin-channel" in job["needs"], name      # a tag off the plugin channel publishes nothing
        assert job["environment"]["name"] == "pypi"
        assert job["permissions"] == {"contents": "read", "id-token": "write"}
        uploads = [step for step in job["steps"] if str(step.get("uses", "")).startswith("pypa/gh-action-pypi-publish")]
        assert len(uploads) == 1 and uploads[0]["with"]["packages-dir"] == "up/", name
        moved = " ".join(step.get("run", "") for step in job["steps"])
        assert f"mv dist/{files} up/" in moved, (name, moved)
    assert "publish" in jobs["verify"]["needs"]
    assert "verify" in jobs["github-release"]["needs"]


def test_third_party_actions_are_pinned_by_commit():
    """Actions outside GitHub's own run by commit SHA, not by a moving branch or tag (review R37): the publish action
    runs in the only job with id-token: write."""
    loose = []
    for path in sorted(WORKFLOWS.glob("*.yml")):
        for line in path.read_text(encoding="utf-8").splitlines():
            m = re.search(r"uses:\s*([^\s#]+)", line)
            if not m or m.group(1).startswith(("./", "actions/")):
                continue
            if not re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", m.group(1)):
                loose.append(f"{path.name}: {m.group(1)}")
    assert loose == []


def test_only_the_release_tag_publishes_an_image():
    """The image of the team server is published only by release.yml publish-image, on a release tag, with packages:
    write in that job alone (allowed by the owner on 2026-12-26); every other build of it stays on the runner."""
    patterns = (r"docker\s+push", r"docker/login-action", r"docker\s+login", r"packages:\s*write", r"push:\s*true",
                r"server_image\.sh[^\n]*--push")
    found = []
    for path in sorted(WORKFLOWS.glob("*.yml")):
        workflow = _load(path.name)
        assert "packages" not in (workflow.get("permissions") or {}), path.name
        for name, job in workflow["jobs"].items():
            text = yaml.safe_dump(job, allow_unicode=True, width=10**6)
            found += [f"{path.name} {name}" for p in patterns if re.search(p, text)]
    assert sorted(set(found)) == ["release.yml publish-image"]
    job = _load("release.yml")["jobs"]["publish-image"]
    assert job["if"] == "github.event_name == 'push' && github.ref_type == 'tag'"
    assert job["permissions"] == {"contents": "read", "packages": "write"}
    assert ":latest" not in yaml.safe_dump(job)


def test_cloud_small_takes_the_wheels_of_its_own_run():
    cloud = _load("cloud.yml")
    jobs = cloud["jobs"]
    names = _uploads("cloud.yml")
    assert "cloud-wheels" in names and "cloud-gate-wheels" in names
    assert jobs["cloud-gate"]["with"]["artifact"] == "cloud-gate-wheels"
    small = jobs["cloud-small"]
    assert small["needs"] == "cloud-wheels" and small["env"]["CLOUD_WHEELS"] == "1"
    downloads = [step["with"] for step in small["steps"]
                 if str(step.get("uses", "")).startswith("actions/download-artifact")]
    assert downloads == [{"name": "cloud-wheels", "path": "deploy/wheels"}]
    assert {"s01-s09", "s10-s29", "l01"} <= set(small["strategy"]["matrix"]["range"])


def test_the_look_into_webview2_runs_by_hand_and_its_helper_never_ships():
    """desktop.yml job probe (web/tools/webview-probe.mjs): only workflow_dispatch with probe: true starts it, the
    usual jobs then stay away, and the cargo feature with its helper is built there alone and uploaded nowhere."""
    workflow = _load("desktop.yml")
    on, jobs = workflow.get(True) or workflow["on"], workflow["jobs"]
    assert on["workflow_dispatch"]["inputs"]["probe"]["default"] is False
    assert "probe" not in on["workflow_call"]["inputs"]                 # a release cannot ask for it
    assert jobs["probe"]["if"] == "${{ inputs.probe }}"
    assert [name for name, job in jobs.items() if "!inputs.probe" in job["if"]] == ["build", "orca-plugin", "check"]
    built = [f"{path.name} {name}" for path in sorted(WORKFLOWS.glob("*.yml"))
             for name, job in _load(path.name)["jobs"].items()
             if any("--features" in step.get("run", "") for step in job.get("steps", []))]
    assert built == ["desktop.yml probe"]
    uploads = [step["with"] for step in jobs["probe"]["steps"] if "upload-artifact" in step.get("uses", "")]
    assert [(u["name"], u["path"]) for u in uploads] == [("webview-probe", "${{ runner.temp }}/webview-probe/")]

    tauri = WORKFLOWS.parents[1] / "desktop" / "src-tauri"
    cargo = tomllib.loads((tauri / "Cargo.toml").read_text(encoding="utf-8"))
    assert "default" not in cargo["features"]
    plugin = cargo["target"]["cfg(windows)"]["dependencies"]["tauri-plugin-global-shortcut"]
    assert plugin["optional"] is True
    lines = (tauri / "src" / "main.rs").read_text(encoding="utf-8").splitlines()
    uses = [i for i, line in enumerate(lines) if re.search(r"\bmod probe;|\bprobe::", line)]
    assert len(uses) == 2
    assert {lines[i - 1].strip() for i in uses} == {'#[cfg(all(windows, feature = "probe"))]'}


def test_the_thief_runs_in_every_check_and_alone_by_hand():
    """desktop.yml, web/tools/webview-thief.mjs: a page with scripts tries every way out of its frame. The step has no
    condition of its own, so no check and no release goes without it; by hand (thief: true) the rest stays away."""
    workflow = _load("desktop.yml")
    on, jobs = workflow.get(True) or workflow["on"], workflow["jobs"]
    assert on["workflow_dispatch"]["inputs"]["thief"]["default"] is False
    assert "thief" not in on["workflow_call"]["inputs"]                 # a release cannot ask for it alone
    assert "inputs.thief" not in jobs["build"]["if"] + jobs["check"]["if"]
    steps = [step for step in jobs["check"]["steps"] if "run" in step]
    at = [i for i, step in enumerate(steps) if "node tools/webview-thief.mjs" in step["run"]]
    assert len(at) == 1 and not {"if", "continue-on-error"} & set(steps[at[0]])
    # what stands before it and has no condition is what it needs: the app installed and Playwright
    alone = [step["name"].split(" ")[0] for step in steps[:at[0]] if "!inputs.thief" not in step.get("if", "")]
    assert alone == ["Silent", "Wizard", "npm"]
    assert all("!inputs.thief" in step["if"] or step["if"] == "always()" for step in steps[at[0] + 1:])
