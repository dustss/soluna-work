"""One isolated, tool-free Harness turn. Never dispatch employee text as a CLI command."""
import json
import sys
from pathlib import Path
from importlib.metadata import version
from deepseek_harness import DeepSeekHarness

def main():
    if any(version(name) != "0.2.3a3" for name in ("deepseek-harness-sdk", "deepseek-harness-runtime-bin")):
        raise RuntimeError("Unverified Harness version")
    job = json.load(sys.stdin)
    workspace = Path.cwd()
    patch = Path(__file__).with_name("office.patch.yml")
    with DeepSeekHarness(
        dsh_home=str(workspace / "runtime"), cwd=str(workspace), runtime_cwd=str(workspace),
        profile="sdk-minimal", patches=(str(patch),), provider="deepseek-official",
        model=job["model"], max_tokens=3000,
        api_key=job["key"], base_url=job["endpoint"],
        env={"DSH_SYSTEM_PROMPT": job["instructions"]},
        initialize_timeout_seconds=12, request_timeout_seconds=45,
    ) as harness:
        result = harness.run("整理下列工作资料，严格按照系统规定的 JSON 格式输出。\n" +
                             json.dumps(job["input"], ensure_ascii=False), time_zone="Asia/Shanghai")
        print(json.dumps({"answer":result.final_response}, ensure_ascii=False))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(type(exc).__name__, file=sys.stderr)
        sys.exit(1)
