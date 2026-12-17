"""Best-effort Linux demo host readings. No GPU runtime or subprocess polling."""
import os
from pathlib import Path
import platform
import re
from urllib.parse import urlsplit


def read(path):
    try:
        return Path(path).read_text().strip()
    except (OSError, UnicodeError):
        return ""


def number(path, divisor=1):
    try:
        return round(int(read(path)) / divisor, 1)
    except ValueError:
        return None


def hardware():
    cpu = next((s.split(":", 1)[1].strip() for s in read("/proc/cpuinfo").splitlines()
                if s.startswith("model name") and ":" in s), None)
    memory = dict(re.findall(r"^(MemTotal|MemAvailable):\s+(\d+)", read("/proc/meminfo"), re.M))
    result = {"host": platform.node(), "cpu": cpu}
    if len(memory) == 2:
        total = int(memory["MemTotal"])
        result.update(total_gib=round(total / 2**20, 1),
                      used_gib=round((total - int(memory["MemAvailable"])) / 2**20, 1))
    for device in sorted(Path("/sys/class/drm").glob("card[0-9]*/device")):
        if read(device / "vendor") != "0x1002":
            continue
        name = read(device / "product_name")
        if not name and cpu and "w/ Radeon" in cpu:
            name = cpu.split("w/ ")[-1]
        result.update(gpu=name or "AMD " + read(device / "device"),
                      busy=number(device / "gpu_busy_percent"))
        for hw in (device / "hwmon").glob("hwmon*"):
            if read(hw / "name") == "amdgpu":
                result.update(mhz=number(hw / "freq1_input", 1e6),
                              watts=number(hw / "power1_average", 1e6),
                              power_label=read(hw / "power1_label") or "Power",
                              temp=number(hw / "temp1_input", 1000))
                break
        break
    return result


def weight_info(paths):
    """Only describe a single identifiable checkpoint, including split GGUFs."""
    groups = {}
    for path in paths:
        if path.suffix.lower() != ".gguf":
            continue
        stem = re.sub(r"-\d{5}-of-\d{5}$", "", path.stem)
        groups.setdefault(stem, set()).add(path)
    if len(groups) != 1:
        return {}
    stem, parts = next(iter(groups.items()))
    for path in parts:
        split = re.search(r"-of-(\d{5})$", path.stem)
        if split and int(split[1]) != len(parts):
            return {}
    match = re.search(r"(?:^|[.-])((?:I?Q\d[\w]*|BF16|F16|F32))$", stem, re.I)
    return {"weight_bytes": sum(p.stat().st_size for p in parts),
            "quant": match[1] if match else None}


def local_loom(url):
    """Match the IPv4 listening socket to a local loom-serve process.

    Return no identification for proxies, remote endpoints or inaccessible procfs.
    """
    u = urlsplit(url)
    if u.hostname != "127.0.0.1" or u.scheme != "http":
        return {}
    port = f"{u.port or 80:04X}"
    listeners = {f[9] for line in read("/proc/net/tcp").splitlines()
                 if len(f := line.split()) > 9 and f[3] == "0A"
                 and f[1] in ("0100007F:" + port, "00000000:" + port)}
    if not listeners:
        return {}
    for process in Path("/proc").glob("[0-9]*"):
        if read(process / "comm") != "loom-serve":
            continue
        try:
            sockets = {f"socket:[{i}]" for i in listeners}
            if not any(os.readlink(fd) in sockets for fd in (process / "fd").iterdir()):
                continue
            exe = (process / "exe").resolve(strict=True)
            if exe.name != "loom-serve":
                continue
            args = (process / "cmdline").read_bytes().decode().split("\0")
            result = {"device": next((x[9:] for x in args if x.startswith("--device=")), None)}
            for parent in exe.parents:
                if (parent / "pyvenv.cfg").exists():
                    versions = list(parent.glob("lib/python*/site-packages/hrx_loom-*.dist-info/METADATA"))
                    if len(versions) == 1:
                        result["version"] = next((s[9:] for s in read(versions[0]).splitlines()
                                                  if s.startswith("Version: ")), None)
                    break
            # A mapped file is stronger evidence than a catalog model name.
            paths = {Path(line.split(maxsplit=5)[5]) for line in read(process / "maps").splitlines()
                     if line.lower().endswith(".gguf") and len(line.split(maxsplit=5)) == 6}
            try:
                result.update(weight_info(paths))
            except OSError:
                pass
            return result
        except (OSError, UnicodeError):
            continue
    return {}
