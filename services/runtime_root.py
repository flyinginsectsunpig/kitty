#!/usr/bin/env python3
"""Builds and checks the filesystem the ai and ledger images ship: only the Debian packages their programs need, without
apt, dpkg, Perl, GPG or a shell. deploy/k3s/RUNBOOK.md, "What the ai and ledger images ship", explains it.

Whole packages only, each with its own record from dpkg's database. Scanners read that database, so everything shipped
from Debian stays visible to them, fixed or not. Standard library only.

    runtime_root.py assemble <new directory> --programs <tree>... [--packages <name>...] [--generated <path>...]
    runtime_root.py check --uid <uid> --programs <tree>... [--removed <Python module>...]

`assemble` runs as root in the image's upgraded `runtime` stage. `check` runs in the finished image, as its user.
"""

import argparse
import importlib
import importlib.util
import locale
import os
import platform
import re
import shutil
import socket
import ssl
import stat
import struct
import sys
import sysconfig
import tempfile
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

INFO = "var/lib/dpkg/info"
STATUS = "var/lib/dpkg/status"

# What a program needs without linking to it: who the OS is, certificates, the C.UTF-8 locale, port names, time zones.
BASE_PACKAGES = ("base-files", "ca-certificates", "libc-bin", "netbase", "tzdata")

# Package management, shells and admin commands. Libraries and data files depend on some of these for their install
# scripts, which never run again. Such a dependency is left out and reported, and the package's record still names it.
NOT_SHIPPED = frozenset(
    """adduser apt bash bsdutils coreutils dash debconf debianutils diffutils dirmngr dpkg findutils gnupg gnupg2 gpg
    gpg-agent gpgconf gpgsm gpgv grep gzip hostname init-system-helpers install-info login login.defs mawk mount
    ncurses-bin passwd perl perl-base sed sensible-utils sqv sysvinit-utils tar ucf util-linux""".split()
)
COMMANDS_NOT_SHIPPED = ("sh", "bash", "apt-get", "dpkg", "perl", "gpg", "gpgv", "pip", "pip3")

# Extension modules of Python's that a Dockerfile may delete before `assemble`, as its service never uses them, and the
# Debian packages that then have nothing left linking to them.
OPTIONAL_MODULES = {
    "_sqlite3": ("libsqlite3-0",),
    "_curses": ("libncursesw6", "libtinfo6"),
    "_curses_panel": ("libncursesw6", "libtinfo6"),
    "readline": ("libreadline8t64", "libtinfo6", "readline-common"),
}

# Written by install scripts, so in no package's file list.
GENERATED = ("/etc/passwd", "/etc/group", "/etc/nsswitch.conf", "/etc/ssl/certs")
GENERATED_IF_PRESENT = ("/etc/ld.so.cache", "/etc/localtime", "/etc/timezone")
DIRECTORIES = ("/dev", "/mnt", "/proc", "/run", "/sys", "/tmp", "/var/tmp")  # shipped empty, with their permissions

# Debian's slim images leave these out of every package.
SLIMMED = tuple(f"/usr/share/{name}/" for name in ("doc", "groff", "info", "linda", "lintian", "locale", "man"))

LIBRARY = re.compile(r"(?:/usr)?/lib(?:64)?(?:/[^/]+-linux-gnu[^/]*)?/[^/]+\.so[^/]*")
PT_LOAD, PT_DYNAMIC = 1, 2
DT_NULL, DT_NEEDED, DT_STRTAB = 0, 1, 5


@dataclass(frozen=True)
class Package:
    name: str
    record: str  # its stanza in dpkg's status file, as it is there
    depends: list[list[str]]  # each dependency, as the alternatives that satisfy it
    provides: list[str]
    files: list[str]
    lists: list[str]  # its files in dpkg's info directory


def names(relation: str) -> list[str]:
    """The package names in `a (>= 1) | b:any`, or in a Provides field."""
    return [part.split("(")[0].split(":")[0].strip() for part in re.split(r"[|,]", relation) if part.strip()]


def installed(root: Path) -> dict[str, Package]:
    packages: dict[str, Package] = {}
    for record in re.split(r"\n{2,}", (root / STATUS).read_text(encoding="utf-8").strip("\n")):
        fields = {key: value.strip() for key, value in re.findall(r"^(\S+?):(.*(?:\n[ \t].*)*)", record, re.M)}
        name, state = fields["Package"], fields["Status"].split()[-1]
        if state in ("config-files", "not-installed"):
            continue
        if state != "installed":
            raise ValueError(f"{name} is {state}, not installed")
        if name in packages:
            raise ValueError(f"{name} is installed for two architectures")
        stem = next(
            (s for s in (name, f"{name}:{fields['Architecture']}") if (root / INFO / f"{s}.list").exists()), None
        )
        if stem is None:
            raise ValueError(f"{name} has no file list")
        relations = ", ".join(fields[key] for key in ("Pre-Depends", "Depends") if key in fields)
        listed = (root / INFO / f"{stem}.list").read_text(encoding="utf-8").splitlines()
        packages[name] = Package(
            name=name,
            record=record,
            depends=[names(relation) for relation in relations.split(",") if relation.strip()],
            provides=names(fields.get("Provides", "")),
            files=[path for path in listed if path not in ("", "/.")],
            lists=[f"{stem}.{kind}" for kind in ("list", "md5sums") if (root / INFO / f"{stem}.{kind}").exists()],
        )
    return packages


def closure(packages: dict[str, Package], wanted: Iterable[str]) -> tuple[set[str], list[str]]:
    """`wanted` and everything they depend on, and the dependencies left out because they're in NOT_SHIPPED."""
    providers = {name: [name] for name in packages}
    for package in packages.values():
        for name in package.provides:
            providers.setdefault(name, []).append(package.name)
    shipped: set[str] = set()
    left_out: set[str] = set()
    waiting = sorted(wanted)
    while waiting:
        name = waiting.pop()
        if name in shipped:
            continue
        if name not in packages:
            raise ValueError(f"{name} isn't installed")
        if name in NOT_SHIPPED:
            raise ValueError(f"{name} is needed, but it's in NOT_SHIPPED")
        shipped.add(name)
        for alternatives in packages[name].depends:
            present = [p for alternative in alternatives for p in providers.get(alternative, [])]
            if not present:
                raise ValueError(f"{name} depends on {' | '.join(alternatives)}, which isn't installed")
            allowed = [p for p in present if p not in NOT_SHIPPED]
            if allowed:
                waiting.append(allowed[0])
            else:
                left_out.add(f"{name} -> {present[0]}")
    return shipped, sorted(left_out)


def needed_libraries(data: bytes) -> set[str]:
    """The libraries a 64-bit little-endian ELF file links to (amd64 and arm64 both are). None for any other file."""
    if data[:6] != b"\x7fELF\x02\x01":
        return set()
    (table,), (size, count) = struct.unpack_from("<Q", data, 32), struct.unpack_from("<HH", data, 54)
    segments = [struct.unpack_from("<IIQQQQ", data, table + i * size) for i in range(count)]
    entries = []
    for kind, _, offset, _, _, length in segments:
        if kind == PT_DYNAMIC:
            for tag, value in struct.iter_unpack("<qQ", data[offset : offset + length // 16 * 16]):
                if tag == DT_NULL:
                    break
                entries.append((tag, value))
    needed = [value for tag, value in entries if tag == DT_NEEDED]
    if not needed:
        return set()
    address = next(value for tag, value in entries if tag == DT_STRTAB)
    strings = next(
        offset + address - start
        for kind, _, offset, start, _, length in segments
        if kind == PT_LOAD and start <= address < start + length
    )
    return {data[strings + at : data.index(b"\0", strings + at)].decode() for at in needed}


def below(top: Path) -> Iterator[Path]:
    """Everything under `top`, without following links."""
    for folder, folders, files in os.walk(top):
        for name in (*folders, *files):
            yield Path(folder, name)


def linked_by(program: Path) -> set[str]:
    """The libraries each file in this tree links to."""
    if not program.is_dir():
        raise ValueError(f"{program} isn't a directory")
    needed: set[str] = set()
    for path in below(program):
        if path.is_file() and not path.is_symlink():
            with path.open("rb") as file:
                start = file.read(4)
                if start == b"\x7fELF":
                    needed |= needed_libraries(start + file.read())
    return needed


def located(path: str, root: Path) -> Path:
    """Where `path` really is below `root`: /lib/x is usr/lib/x, as /lib is a link. A link itself isn't followed."""
    inside = root / path.lstrip("/")
    return (inside.parent.resolve() / inside.name).relative_to(root.resolve())


def ship(relative: Path, root: Path, target: Path) -> None:
    """Copies a file, a link or an empty directory, and the directories above it, with owners and permissions."""
    for part in (*reversed(relative.parents[:-1]), relative):
        source, copy = root / part, target / part
        if os.path.lexists(copy):
            continue
        info = source.lstat()
        if stat.S_ISDIR(info.st_mode):
            copy.mkdir()
        elif stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
            shutil.copy2(source, copy, follow_symlinks=False)
        else:
            raise ValueError(f"/{part.as_posix()} is neither a file, a link nor a directory")
        if hasattr(os, "chown"):
            os.chown(copy, info.st_uid, info.st_gid, follow_symlinks=False)
        if not stat.S_ISLNK(info.st_mode):
            copy.chmod(stat.S_IMODE(info.st_mode))  # after chown, which clears setuid


def assemble(
    root: Path, target: Path, programs: Iterable[str], packages: Iterable[str] = (), generated: Iterable[str] = ()
) -> list[str]:
    """Fills `target`, a new directory, and returns what to print. `programs` are copied by the Dockerfile itself."""
    known = installed(root)
    owners = {Path(path).name: p.name for p in known.values() for path in p.files if LIBRARY.fullmatch(path)}
    linked = set().union(*(linked_by(root / tree.lstrip("/")) for tree in programs))
    # A name no package has is one the program brings itself, or one that was already missing (Tk, for _tkinter).
    libraries = {owners[name] for name in linked if name in owners}
    shipped, left_out = closure(known, {*BASE_PACKAGES, *packages, *libraries})

    target.mkdir()
    absent = []
    recorded = set()
    for name in sorted(shipped):
        for path in known[name].files:
            relative = located(path, root)
            recorded.add(relative)
            if os.path.lexists(root / relative):
                ship(relative, root, target)
            elif not f"{path}/".startswith(SLIMMED):
                absent.append(path)
        for listing in known[name].lists:
            ship(Path(INFO, listing), root, target)
    records = [p.record for p in known.values() if p.name in shipped]
    (target / STATUS).write_text("".join(f"{record}\n\n" for record in records), encoding="utf-8", newline="\n")

    for path in DIRECTORIES:
        ship(located(path, root), root, target)
    foreign = {located(path, root): p.name for p in known.values() if p.name not in shipped for path in p.files}
    present = [path for path in GENERATED_IF_PRESENT if os.path.lexists(root / path.lstrip("/"))]
    for path in (*GENERATED, *present, *generated):
        top = root / located(path, root)
        for found in (top, *below(top)):
            relative = found.relative_to(root)
            is_directory = found.is_dir() and not found.is_symlink()
            if not is_directory and relative in foreign and relative not in recorded:
                raise ValueError(f"/{relative.as_posix()} belongs to {foreign[relative]}, which isn't shipped")
            ship(relative, root, target)
    return [
        f"{len(shipped)} of {len(known)} Debian packages: {' '.join(sorted(shipped))}",
        f"dependencies left out: {', '.join(left_out) or 'none'}",
        f"listed by a package but not in the base image: {' '.join(absent) or 'none'}",
    ]


def unrecorded(root: Path, programs: Iterable[str]) -> list[str]:
    """Files under /usr, outside the programs' own trees, that no package in the image's dpkg database has."""
    recorded = {located(path, root) for package in installed(root).values() for path in package.files}
    own = [root / tree.lstrip("/") for tree in programs]
    return [
        f"/{path.relative_to(root).as_posix()}"
        for path in below(root / "usr")
        if (path.is_symlink() or not path.is_dir())
        and not any(path.is_relative_to(tree) for tree in own)
        and path.relative_to(root) not in recorded
    ]


def identity_problems(uid: int) -> Iterator[str]:
    import pwd  # not on Windows, where the tests also run

    if os.getuid() != uid:
        yield f"runs as uid {os.getuid()}, not {uid}"
    if uid not in {user.pw_uid for user in pwd.getpwall()}:
        yield f"uid {uid} isn't in /etc/passwd"
    release = platform.freedesktop_os_release()
    version = Path("/etc/debian_version").read_text(encoding="utf-8").strip()
    if release["ID"] != "debian" or version.split(".")[0] != release["VERSION_ID"]:
        yield f"isn't recognisable as Debian: {release['ID']} {release['VERSION_ID']}, debian_version {version}"


def package_problems(programs: Iterable[str]) -> Iterator[str]:
    packages = installed(Path("/")).keys()
    if missing := set(BASE_PACKAGES) - packages:
        yield f"packages missing: {sorted(missing)}"
    if refused := NOT_SHIPPED & packages:
        yield f"packages that shouldn't be here: {sorted(refused)}"
    if files := unrecorded(Path("/"), programs):
        yield f"files no package accounts for: {files}"
    if commands := [command for command in COMMANDS_NOT_SHIPPED if shutil.which(command)]:
        yield f"commands that shouldn't be here: {commands}"


def system_problems() -> Iterator[str]:
    # Both forms: OpenSSL (Python, .NET) looks certificates up in the directory, other clients read the one file.
    folder = ssl.get_default_verify_paths().capath
    links = list(Path(folder).glob("*.0")) if folder else []
    if not links or not all(link.exists() for link in links):
        yield f"OpenSSL's certificate directory is missing, empty or has broken links: {folder}"
    if not ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt").cert_store_stats()["x509_ca"]:
        yield "ca-certificates.crt has no certificates"
    if not re.search(r"^hosts:.*\bdns\b", Path("/etc/nsswitch.conf").read_text(encoding="utf-8"), re.M):
        yield "nsswitch.conf doesn't look host names up in DNS"
    if not socket.getaddrinfo("localhost", "https", type=socket.SOCK_STREAM):
        yield "localhost has no address"
    with open("/usr/share/zoneinfo/Africa/Johannesburg", "rb") as file:
        if datetime(2027, 1, 1, tzinfo=ZoneInfo.from_file(file)).utcoffset() != timedelta(hours=2):
            yield "Africa/Johannesburg isn't two hours ahead of UTC"
    if (mode := stat.S_IMODE(os.stat("/tmp").st_mode)) != 0o1777:
        yield f"/tmp has mode {mode:o}"
    with tempfile.TemporaryFile(dir="/tmp") as file:
        file.write(b"writable")
    locale.setlocale(locale.LC_ALL, "C.UTF-8")


def python_problems() -> Iterator[str]:
    modules = {path.name.split(".")[0] for path in Path(sysconfig.get_config_var("DESTSHARED")).glob("*.so")}
    if "_ssl" not in modules:
        yield "Python's extension modules weren't found"
    for name in sorted(modules):
        if name == "_tkinter" or re.match(r"_?xx|_test|_ctypes_test", name):  # Tk was never there; CPython's own tests
            continue
        try:
            importlib.import_module(name)
        except ImportError as e:
            yield f"Python can't import {name}: {e}"


def removal_problems(removed: Iterable[str]) -> Iterator[str]:
    if present := [name for name in removed if importlib.util.find_spec(name)]:
        yield f"Python modules that should have been removed: {present}"
    unused = {package for name in removed for package in OPTIONAL_MODULES[name]}
    if left := unused & installed(Path("/")).keys():
        yield f"packages only removed Python modules needed: {sorted(left)}"


def check(uid: int, programs: list[str], removed: list[str]) -> list[str]:
    return [
        *identity_problems(uid),
        *package_problems(programs),
        *system_problems(),
        *python_problems(),
        *removal_problems(removed),
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Builds and checks the filesystem the ai and ledger images ship.")
    commands = parser.add_subparsers(dest="command", required=True)
    assembling = commands.add_parser("assemble")
    assembling.add_argument("target", type=Path)
    assembling.add_argument("--packages", nargs="+", default=[], help="packages to ship besides the base ones")
    assembling.add_argument("--generated", nargs="+", default=[], help="paths no package owns, copied with contents")
    checking = commands.add_parser("check")
    checking.add_argument("--uid", type=int, required=True)
    checking.add_argument(
        "--removed", nargs="+", default=[], choices=OPTIONAL_MODULES, help="Python modules the Dockerfile deleted"
    )
    for command in (assembling, checking):
        command.add_argument("--programs", nargs="+", required=True, help="trees the image has besides Debian's packages")
    args = parser.parse_args(argv)
    if args.command == "assemble":
        print("\n".join(assemble(Path("/"), args.target, args.programs, args.packages, args.generated)))
        return 0
    problems = check(args.uid, args.programs, args.removed)
    print("\n".join(problems or ["the image has what it needs, and dpkg's records match it"]))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
