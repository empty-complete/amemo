"""Перевод пути клиента в путь службы (amemo/agents/hostpath.py): WSL ↔ Windows, без обращения к диску и реестру."""
from amemo.agents import hostpath


def windows(path, *, distros=(), there=()):
    return hostpath.local(path, windows=True, distros=lambda: list(distros), exists=lambda p: p in there)


def posix(path, *, there=()):
    return hostpath.local(path, windows=False, exists=lambda p: p in there)


def test_own_paths_stay_as_they_are():
    assert windows(r"C:\work\repo") == r"C:\work\repo"
    assert windows(r"\\wsl.localhost\Ubuntu\home\ann") == r"\\wsl.localhost\Ubuntu\home\ann"
    assert posix("/home/ann/repo") == "/home/ann/repo"


def test_windows_service_reads_a_wsl_mount_as_a_drive():
    assert windows("/mnt/c/work/repo") == r"C:\work\repo"
    assert windows("/mnt/d") == "D:\\"


def test_windows_service_finds_the_distro_that_has_the_path():
    there = {r"\\wsl.localhost\Debian\home\ann\repo"}
    assert windows("/home/ann/repo", distros=("Ubuntu", "Debian"), there=there) == \
        r"\\wsl.localhost\Debian\home\ann\repo"
    assert windows("/home/ann/repo", distros=("Ubuntu",), there=there) is None
    assert windows("/home/ann/repo") is None


def test_posix_service_reads_a_windows_drive_under_mnt():
    assert posix(r"C:\work\repo", there={"/mnt/c/work/repo"}) == "/mnt/c/work/repo"
    assert posix("C:/work/repo", there={"/mnt/c/work/repo"}) == "/mnt/c/work/repo"
    assert posix(r"C:\work\repo") is None


def test_not_a_path_is_none():
    for value in (None, 5, "", "   ", "a\0b", "${cwd}"):
        assert windows(value) is None and posix(value) is None
