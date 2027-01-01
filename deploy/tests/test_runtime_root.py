"""services/runtime_root.py: the filesystem the ai and ledger images ship, built here from made-up Debian trees, and the
Dockerfiles that use it. The image builds themselves run its `check` command."""

import importlib.util
import json
import os
import re
import stat
import struct
import sys
from types import SimpleNamespace

import pytest

from helpers import REPO
from test_pillow_runtime import instructions, only

spec = importlib.util.spec_from_file_location("runtime_root", REPO / "services" / "runtime_root.py")
runtime_root = importlib.util.module_from_spec(spec)
sys.modules["runtime_root"] = runtime_root  # its dataclass looks its own module up
spec.loader.exec_module(runtime_root)

LIB = "/usr/lib/aarch64-linux-gnu"
linux = pytest.mark.skipif(sys.platform != "linux", reason="links, permissions and dpkg's name:arch files")


def elf(*needed: str) -> bytes:
    """A 64-bit little-endian ELF file with only what links it to these libraries."""
    strings, names_at = b"\0", []
    for name in needed:
        names_at.append(len(strings))
        strings += name.encode() + b"\0"
    strings_at, base = 64 + 2 * 56, 0x10000
    dynamic_at = strings_at + len(strings)
    entries = [*((1, at) for at in names_at), (5, base + strings_at), (0, 0), (1, 9999)]  # nothing counts after the 0
    dynamic = b"".join(struct.pack("<qQ", *entry) for entry in entries)
    size = dynamic_at + len(dynamic)
    header = struct.pack("<16sHHIQQQIHHHHHH", b"\x7fELF\x02\x01\x01", 3, 183, 1, 0, 64, 0, 0, 64, 56, 2, 0, 0, 0)
    load = struct.pack("<IIQQQQQQ", 1, 4, 0, base, base, size, size, 4096)
    table = struct.pack("<IIQQQQQQ", 2, 4, dynamic_at, base + dynamic_at, base + dynamic_at, len(dynamic), len(dynamic), 8)
    return header + load + table + strings + dynamic


class Debian:
    """A root filesystem with a dpkg database: the base packages, and what a test adds."""

    def __init__(self, root):
        self.root, self.records = root, []
        for name in ("dev", "mnt", "proc", "run", "sys", "tmp", "var/tmp", "app", runtime_root.INFO):
            (root / name).mkdir(parents=True)
        for name in ("passwd", "group", "nsswitch.conf"):
            self.write(f"/etc/{name}", name)
        self.write("/etc/ssl/certs/ca-certificates.crt", "certificates")
        self.package("base-files", ["/etc/debian_version", "/usr/lib/os-release"], pre_depends="awk")
        self.package("mawk", ["/usr/bin/mawk"], provides="awk")
        self.package("debconf", ["/usr/bin/debconf"], depends="perl-base", provides="debconf-2.0")
        self.package("perl-base", ["/usr/bin/perl"])
        self.package("libc6", [f"{LIB}/libc.so.6"], depends="libgcc-s1")
        self.package("libgcc-s1", [f"{LIB}/libgcc_s.so.1"], depends="libc6 (>= 2.35)")
        self.package("libc-bin", ["/usr/sbin/ldconfig"], depends="libc6 (>> 2.41), libc6 (<< 2.42)")
        self.package("openssl", ["/usr/bin/openssl"], depends="libc6 (>= 2.34)")
        self.package("ca-certificates", ["/usr/share/ca-certificates/root.crt"],
                     depends="openssl (>= 1.1.1), debconf (>= 0.5) | debconf-2.0")  # fmt: skip
        self.package("netbase", ["/etc/services"])
        self.package("tzdata", ["/usr/share/zoneinfo/Africa/Johannesburg"], depends="debconf (>= 0.5) | debconf-2.0")

    def write(self, path, content):
        file = self.root / path.lstrip("/")
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content if isinstance(content, bytes) else content.encode())
        return file

    def package(self, name, files=(), listed=(), status="install ok installed", stem=None, **relations):
        """`listed` paths are only in the package's file list. `files` are on disk too."""
        for path in files:
            self.write(path, f"{name} {path}")
        listing = "".join(f"{path}\n" for path in ("/.", *files, *listed))
        self.write(f"/{runtime_root.INFO}/{stem or name}.list", listing)
        self.write(f"/{runtime_root.INFO}/{stem or name}.md5sums", "sums\n")
        fields = [f"{key.replace('_', '-').title()}: {value}" for key, value in relations.items()]
        lines = [f"Package: {name}", f"Status: {status}", "Architecture: arm64", "Version: 1.0-1+deb13u1", *fields,
                 f"Description: {name}", " More about it.", " .", " And more."]  # fmt: skip
        self.records.append("\n".join(lines))

    def assemble(self, packages=(), generated=()):
        status = "".join(f"{record}\n\n" for record in self.records)
        self.write(f"/{runtime_root.STATUS}", status)
        target = self.root / "runtime-root"
        report = runtime_root.assemble(self.root, target, ["/app"], packages, generated)
        return target, "\n".join(report)


@pytest.fixture
def debian(tmp_path):
    return Debian(tmp_path / "root")


def shipped(target) -> set[str]:
    return set(runtime_root.installed(target))


BASE = {"base-files", "ca-certificates", "libc-bin", "libc6", "libgcc-s1", "netbase", "openssl", "tzdata"}


# ---- which packages ----


def test_the_base_packages_ship_with_their_dependencies_and_nothing_else(debian):
    debian.package("apt", ["/usr/bin/apt"], depends="libc6")
    debian.package("libunused1", [f"{LIB}/libunused.so.1"])
    target, report = debian.assemble()
    assert shipped(target) == BASE
    for path in ("apt", "perl", "mawk", "debconf"):
        assert not (target / "usr/bin" / path).exists(), path
    assert not (target / LIB.lstrip("/") / "libunused.so.1").exists()
    # Left out, and said so.
    for dependency in ("base-files -> mawk", "ca-certificates -> debconf", "tzdata -> debconf"):
        assert dependency in report


def test_the_libraries_a_program_links_to_bring_their_packages(debian):
    debian.package("libstdc++6", [f"{LIB}/libstdc++.so.6"], depends="gcc-14-base (= 14.2.0), libc6")
    debian.package("gcc-14-base")
    debian.write("/app/wheel/native.so", elf("libstdc++.so.6", "libbundled.so.1"))  # the wheel has the second one itself
    debian.write("/app/wheel/notes.txt", "libunused.so.1")
    target, _ = debian.assemble()
    assert shipped(target) == BASE | {"libstdc++6", "gcc-14-base"}
    assert (target / LIB.lstrip("/") / "libstdc++.so.6").is_file()


def test_named_packages_bring_indirect_and_virtual_dependencies(debian):
    debian.package("poppler-utils", ["/usr/bin/pdfinfo"], depends="libpoppler147 (= 25.03.0)")
    debian.package("libpoppler147", [f"{LIB}/libpoppler.so.147"], depends="fonts-none | fonts-any:any")
    debian.package("fonts-liberation", ["/usr/share/fonts/sans.ttf"], provides="fonts-any (= 2)")
    target, _ = debian.assemble(["poppler-utils"])
    assert shipped(target) == BASE | {"poppler-utils", "libpoppler147", "fonts-liberation"}


def test_a_package_that_may_not_ship_cant_be_asked_for_or_linked_to(debian):
    with pytest.raises(ValueError, match="perl-base is needed"):
        debian.assemble(["perl-base"])
    debian.package("dpkg", [f"{LIB}/libdpkg.so.1"])
    debian.write("/app/tool", elf("libdpkg.so.1"))
    with pytest.raises(ValueError, match="dpkg is needed"):
        debian.assemble()


def test_an_unknown_package_or_a_missing_dependency_stops_the_build(debian):
    with pytest.raises(ValueError, match="poppler-utils isn't installed"):
        debian.assemble(["poppler-utils"])
    debian.package("fontconfig", depends="libexpat1")
    with pytest.raises(ValueError, match="fontconfig depends on libexpat1, which isn't installed"):
        debian.assemble(["fontconfig"])


def test_only_fully_installed_packages_count(debian):
    debian.package("removed", status="deinstall ok config-files")
    target, _ = debian.assemble()
    assert "removed" not in shipped(target)
    debian.package("broken", status="install ok half-configured")
    with pytest.raises(ValueError, match="broken is half-configured"):
        debian.assemble()


def test_linked_libraries_are_read_from_elf_files_only():
    assert runtime_root.needed_libraries(elf("libc.so.6", "libssl.so.3")) == {"libc.so.6", "libssl.so.3"}
    assert runtime_root.needed_libraries(elf()) == set()
    assert runtime_root.needed_libraries(b"#!/bin/sh\n") == set()
    assert runtime_root.needed_libraries(b"\x7fELF\x01\x01" + bytes(60)) == set()  # 32-bit


# ---- what a scanner sees ----


def test_dpkgs_records_are_copied_as_they_are(debian):
    target, _ = debian.assemble()
    records = (target / runtime_root.STATUS).read_text(encoding="utf-8")
    kept = [record for record in debian.records if re.match(r"Package: (\S+)", record)[1] in BASE]
    assert len(kept) == len(BASE)
    assert records == "".join(f"{record}\n\n" for record in kept)
    # Also the dependencies that were left out: the record isn't edited to look complete.
    assert "Depends: openssl (>= 1.1.1), debconf (>= 0.5) | debconf-2.0" in records
    lists = {path.name for path in (target / runtime_root.INFO).iterdir()}
    assert lists == {f"{name}.{kind}" for name in BASE for kind in ("list", "md5sums")}


def test_a_package_ships_whole(debian):
    debian.package("libtiff6", [f"{LIB}/libtiff.so.6", "/usr/share/doc/libtiff6/copyright"],
                   listed=["/usr/share/doc/libtiff6/changelog.gz", "/usr/lib/gone.conf"])  # fmt: skip
    target, report = debian.assemble(["libtiff6"])
    for path in (f"{LIB}/libtiff.so.6", "/usr/share/doc/libtiff6/copyright"):
        assert (target / path.lstrip("/")).read_text() == f"libtiff6 {path}"
    # The slim base image has no changelogs. Anything else it lacks is reported.
    assert "changelog" not in report
    assert "/usr/lib/gone.conf" in report


def test_a_file_without_a_package_is_found(debian):
    target, _ = debian.assemble()
    (target / "usr/local/bin").mkdir(parents=True)
    (target / "usr/local/bin/python3").write_bytes(b"")
    assert runtime_root.unrecorded(target, ["/usr/local"]) == []
    (target / "usr/bin/stray").write_bytes(b"")
    assert runtime_root.unrecorded(target, ["/usr/local"]) == ["/usr/bin/stray"]


# ---- generated files and the filesystem ----


def test_generated_files_ship_but_never_another_packages(debian):
    debian.write("/home/app/settings/empty.conf", "")
    target, _ = debian.assemble(generated=["/home/app"])
    assert (target / "etc/passwd").read_text() == "passwd"
    assert (target / "etc/ssl/certs/ca-certificates.crt").read_text() == "certificates"
    assert (target / "home/app/settings/empty.conf").is_file()
    assert (target / "tmp").is_dir()


def test_a_generated_path_with_an_unshipped_packages_file_stops_the_build(debian):
    debian.package("bash", ["/etc/skel/.bashrc"])
    with pytest.raises(ValueError, match=r"/etc/skel/\.bashrc belongs to bash"):
        debian.assemble(generated=["/etc/skel"])


@linux
def test_links_and_permissions_survive(debian):
    (debian.root / "lib").symlink_to("usr/lib")
    (debian.root / "tmp").chmod(0o1777)
    debian.write("/home/app/.keep", "")
    (debian.root / "home/app").chmod(0o700)
    # As older packages list them: through /lib, which is a link.
    debian.write(f"{LIB}/libz.so.1.3", "zlib")
    (debian.root / LIB.lstrip("/") / "libz.so.1").symlink_to("libz.so.1.3")
    old = LIB.removeprefix("/usr")
    debian.package("zlib1g", listed=["/lib", f"{old}/libz.so.1", f"{old}/libz.so.1.3"], stem="zlib1g:arm64")
    debian.write("/app/native.so", elf("libz.so.1"))
    target, report = debian.assemble(generated=["/home/app"])
    assert "zlib1g" in shipped(target)
    assert os.readlink(target / "lib") == "usr/lib"
    assert os.readlink(target / LIB.lstrip("/") / "libz.so.1") == "libz.so.1.3"
    assert (target / old.lstrip("/") / "libz.so.1").read_text() == "zlib"
    assert (target / runtime_root.INFO / "zlib1g:arm64.list").is_file()
    assert stat.S_IMODE((target / "tmp").stat().st_mode) == 0o1777
    assert stat.S_IMODE((target / "home/app").stat().st_mode) == 0o700
    assert runtime_root.unrecorded(target, []) == []
    assert "not in the base image: none" in report


# ---- the Dockerfiles ----


TERMINAL = ["_curses", "_curses_panel", "readline"]
REMOVED = {"ai": ["_sqlite3", *TERMINAL], "ledger": TERMINAL}


def json_run(line: str) -> list[str]:
    return json.loads(re.sub(r"^RUN (--mount=\S+ )*", "", line))


@pytest.mark.parametrize("service", ["ai", "ledger"])
def test_only_the_unused_python_modules_are_deleted_and_before_packages_are_chosen(service):
    lines = instructions(service)
    removal = only(lines, "lib-dynload")
    assert only(lines, " AS runtime") < removal < only(lines, " assemble ")
    # Not `rm -f`: a Python without one of these files has to stop the build, so this gets looked at.
    files = " ".join(f"{name}.*.so" for name in REMOVED[service])
    assert lines[removal].endswith(f" && (cd /usr/local/lib/python3.13/lib-dynload && rm {files})")


TERMINAL_PACKAGES = {"libncursesw6", "libreadline8t64", "libtinfo6", "readline-common"}


@pytest.mark.parametrize(
    ("deleted", "packages", "expected"),
    [
        ([], [], {"libsqlite3-0"} | TERMINAL_PACKAGES),
        (REMOVED["ai"], [], set()),
        (REMOVED["ledger"], ["libnss3"], {"libnss3", "libsqlite3-0"}),
    ],
    ids=["nothing deleted", "ai", "ledger"],
)
def test_the_libraries_only_deleted_modules_link_to_dont_ship(debian, deleted, packages, expected):
    debian.package("libsqlite3-0", [f"{LIB}/libsqlite3.so.0"], depends="libc6")
    debian.package("libtinfo6", [f"{LIB}/libtinfo.so.6"], depends="libc6")
    debian.package("libncursesw6", [f"{LIB}/libncursesw.so.6", f"{LIB}/libpanelw.so.6"], depends="libtinfo6")
    debian.package("readline-common", ["/usr/share/readline/inputrc"])
    debian.package("libreadline8t64", [f"{LIB}/libreadline.so.8"], depends="readline-common, libtinfo6")
    debian.package("libnss3", [f"{LIB}/libnss3.so"], depends="libsqlite3-0")
    links = {"_sqlite3": ["libsqlite3.so.0"], "_curses": ["libncursesw.so.6", "libtinfo.so.6"],
             "_curses_panel": ["libpanelw.so.6", "libncursesw.so.6"], "readline": ["libreadline.so.8"]}  # fmt: skip
    assert links.keys() == runtime_root.OPTIONAL_MODULES.keys()
    for name in links.keys() - set(deleted):
        debian.write(f"/app/lib-dynload/{name}.cpython-313-aarch64-linux-gnu.so", elf(*links[name]))
    target, _ = debian.assemble(packages)
    assert shipped(target) == BASE | expected
    # And `check --removed` looks for exactly the packages that went.
    looked_for = {package for name in deleted for package in runtime_root.OPTIONAL_MODULES[name]}
    assert looked_for == ({"libsqlite3-0"} | TERMINAL_PACKAGES) - expected


def test_a_deleted_module_and_its_packages_have_to_be_gone(monkeypatch):
    removed = ["_sqlite3", "readline"]
    for name in removed:
        monkeypatch.setitem(sys.modules, name, None)  # can't be imported
    monkeypatch.setattr(runtime_root, "installed", lambda root: dict.fromkeys(BASE))
    assert list(runtime_root.removal_problems(removed)) == []
    monkeypatch.setitem(sys.modules, "readline", SimpleNamespace(__spec__="found"))
    monkeypatch.setattr(runtime_root, "installed", lambda root: dict.fromkeys(BASE | {"libsqlite3-0", "libtinfo6"}))
    modules, packages = runtime_root.removal_problems(removed)
    assert modules.endswith("['readline']")
    assert packages.endswith("['libsqlite3-0', 'libtinfo6']")


def test_no_service_uses_a_deleted_module():
    sources = [p for service in REMOVED for p in (REPO / "services" / service / "src").rglob("*.py")]
    assert len(sources) > 1
    used = re.compile(r"^\s*(?:import|from)\s+_?(?:sqlite3|curses|readline)\b", re.M)
    assert [p.name for p in sources if used.search(p.read_text(encoding="utf-8"))] == []


def test_the_ai_image_builds_its_mcp_server_on_the_real_sdk():
    lines = instructions("ai")
    smoke = only(lines, "from mcp.server import MCPServer")
    assert smoke > only(lines, "USER kitty") > only(lines, "FROM scratch")
    code = json_run(lines[smoke])[-1]
    compile(code, "Dockerfile", "exec")
    for needed in ("create_app(Settings(", "mcp_public_url=", "assert '/mcp' in "):
        assert needed in code


@pytest.mark.parametrize("service", ["ai", "ledger"])
def test_the_builds_mount_only_the_script(service):
    """services/ on a developer's machine has local artifacts and may have secrets."""
    lines = [line for line in instructions(service) if "--mount" in line or "runtime_root.py" in line]
    assert len(lines) == 2  # assemble and check
    for line in lines:
        mounts = re.findall(r"--mount=(\S+)", line)
        assert mounts == ["type=bind,source=services/runtime_root.py,target=/mnt/runtime_root.py"]


@pytest.mark.parametrize(("service", "uid"), [("ai", "10001"), ("ledger", "1654")])
def test_the_image_is_the_assembled_filesystem_and_checks_itself(service, uid):
    lines = instructions(service)
    last = only(lines, "FROM scratch")
    image = lines[last:]
    assert image[0] == "FROM scratch AS image" and not any(line.startswith("FROM ") for line in image[1:])

    assembling = re.search(r"runtime_root\.py assemble /runtime-root --programs ([^-]+)", lines[only(lines, " assemble ")])
    programs = assembling[1].split()
    copies = [line for line in image if line.startswith(("COPY", "ADD"))]
    assert copies == ["COPY --from=runtime /runtime-root/ /",
                      *(f"COPY --from=runtime {tree}/ {tree}/" for tree in programs)]  # fmt: skip

    # Every check runs as the service's user, after the last thing that changes the filesystem, and without a shell.
    user = next(i for i, line in enumerate(image) if line.startswith("USER "))
    runs = [i for i, line in enumerate(image) if line.startswith("RUN ")]
    assert max(image.index(copy) for copy in copies) < user < min(runs)
    commands = [json_run(image[i]) for i in runs]
    (check,) = [command for command in commands if "/mnt/runtime_root.py" in command]
    script = check.index("/mnt/runtime_root.py")
    assert check[script + 1 :] == ["check", "--uid", uid, "--programs", *programs, "--removed", *REMOVED[service]]


@pytest.mark.parametrize("service", ["ai", "ledger"])
def test_pip_is_gone_before_the_runtime_is_copied(service):
    lines = instructions(service)
    removal = lines[only(lines, "pip uninstall -y pip")]
    assert "rm -rf /usr/local/lib/python3.13/ensurepip" in removal  # pip's own wheel, bundled with Python
    assert only(lines, "pip uninstall -y pip") < only(lines, " assemble ")


def test_the_ledger_image_has_what_poppler_needs():
    assembling = instructions("ledger")[only(instructions("ledger"), " assemble ")]
    assert "--packages poppler-utils fonts-liberation fontconfig " in assembling
    assert assembling.endswith("--generated /etc/fonts /var/cache/fontconfig /home/app")
    assert ["fc-cache", "-f"] in [json_run(line) for line in instructions("ledger") if line.startswith("RUN [")]


def test_neither_image_ships_a_command_for_managing_packages():
    for name in ("apt", "dpkg", "debconf", "perl", "perl-base", "gpg", "gpgv", "gnupg", "bash", "dash", "coreutils"):
        assert name in runtime_root.NOT_SHIPPED, name
    assert not runtime_root.NOT_SHIPPED & set(runtime_root.BASE_PACKAGES)
