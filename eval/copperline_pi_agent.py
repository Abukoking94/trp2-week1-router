"""
Custom Harbor Agent for Copperline Pi 1.8.0 Model-Routing Plugin.

Runs inside Harbor's SWE-rebench Docker container:
  1. Installs Node.js (if absent) and pinned `@earendil-works/pi-coding-agent@1.8.0`.
  2. Copies `models/models.json`, `prices/prices.yaml`, `policy/policy.yaml`, and `plugin/`
     into `/opt/copperline-router` inside the container (and `~/.pi/agent/models.json`).
  3. Runs Pi in print/JSON mode on the task's `instruction.md`:
       - Config A (`pinned_A`):   pi --model google/gemini-3.5-flash
       - Config B (`pinned_B`):   pi --model google/gemini-3.5-flash-lite
       - Config Best (`routed`):  pi -e /opt/copperline-router/plugin/src/index.ts --model copperline/auto
  4. Writes Copperline's JSONL decision trace directly to `/logs/agent/copperline-decisions.jsonl`
     so Harbor preserves it alongside `result.json` as proof that the plugin loaded and routed.

Usage with Harbor CLI:
  harbor run \\
    --dataset swe-rebench-leaderboard \\
    --task-name nesquena__hermes-webui-330_interface \\
    --agent-import-path eval.copperline_pi_agent:CopperlinePiAgent \\
    --agent-kwarg mode=routed \\
    --agent-kwarg engine=rules
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from typing import Any

from harbor.agents.installed.base import BaseInstalledAgent, ExecInput
from harbor.models.agent.context import AgentContext

REPO_ROOT = Path(__file__).resolve().parent.parent
PI_VERSION = "1.8.0"


class CopperlinePiAgent(BaseInstalledAgent):
    """Harbor agent running pinned Pi 1.8.0 with Copperline's routing extension."""

    SUPPORTS_ATIF: bool = False

    def __init__(
        self,
        logs_dir: Path,
        model_name: str | None = None,
        mode: str = "routed",  # "pinned_A" | "pinned_B" | "routed"
        engine: str = "rules",  # "rules" | "classifier"
        max_turns: int = 35,
        *args: Any,
        **kwargs: Any,
    ) -> None:
        super().__init__(logs_dir=logs_dir, model_name=model_name, *args, **kwargs)
        self.mode = mode
        self.engine = engine
        self.max_turns = max_turns

    @staticmethod
    def name() -> str:
        return "copperline-pi"

    def version(self) -> str:
        return f"pi-{PI_VERSION}-copperline-1.0.0"

    @property
    def _install_agent_template_path(self) -> Path:
        return Path(__file__).resolve().parent / "install-copperline-pi.sh.j2"

    def _effective_model(self) -> str:
        if self.model_name:
            return self.model_name
        if self.mode == "pinned_A":
            return "google/gemini-3.5-flash"
        if self.mode == "pinned_B":
            return "google/gemini-3.5-flash-lite"
        return "copperline/auto"

    async def setup(self, environment: Any) -> None:
        """Install Node + Pi 1.8.0 and upload Copperline plugin/config into the container."""
        await super().setup(environment)

        # Upload Copperline router files into /opt/copperline-router inside container
        await environment.exec(command="mkdir -p /opt/copperline-router/plugin/src/engines /opt/copperline-router/prices /opt/copperline-router/policy /root/.pi/agent")

        files_to_upload = [
            (REPO_ROOT / "models" / "models.json", "/root/.pi/agent/models.json"),
            (REPO_ROOT / "prices" / "prices.yaml", "/opt/copperline-router/prices/prices.yaml"),
            (REPO_ROOT / "policy" / "policy.yaml", "/opt/copperline-router/policy/policy.yaml"),
            (REPO_ROOT / "plugin" / "package.json", "/opt/copperline-router/plugin/package.json"),
            (REPO_ROOT / "plugin" / "tsconfig.json", "/opt/copperline-router/plugin/tsconfig.json"),
        ]
        for src_file in (REPO_ROOT / "plugin" / "src").rglob("*.ts"):
            rel = src_file.relative_to(REPO_ROOT)
            files_to_upload.append((src_file, f"/opt/copperline-router/{rel.as_posix()}"))

        for local_path, container_path in files_to_upload:
            if local_path.exists():
                await environment.upload_file(local_path, container_path)

    def create_run_agent_commands(self, instruction: str) -> list[ExecInput]:
        escaped_instruction = shlex.quote(instruction)
        model = self._effective_model()

        env: dict[str, str] = {
            "GEMINI_API_KEY": os.environ.get("GEMINI_API_KEY", ""),
            "OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", ""),
            "COPPERLINE_ENGINE": self.engine,
            "COPPERLINE_POLICY_PATH": "/opt/copperline-router/policy/policy.yaml",
            "COPPERLINE_PRICES_PATH": "/opt/copperline-router/prices/prices.yaml",
            "COPPERLINE_DECISIONS_LOG": "/logs/agent/copperline-decisions.jsonl",
        }
        if self.mode == "pinned_A":
            env["COPPERLINE_PIN_MODEL"] = "google/gemini-3.5-flash"
        elif self.mode == "pinned_B":
            env["COPPERLINE_PIN_MODEL"] = "google/gemini-3.5-flash-lite"

        ext_flag = (
            "-e /opt/copperline-router/plugin/src/index.ts"
            if self.mode == "routed"
            else ""
        )

        # Always run Pi in non-interactive JSON print mode so every event & usage line is captured
        cmd = (
            f"pi --mode json --no-session {ext_flag} --model {shlex.quote(model)} "
            f"-p {escaped_instruction} "
            f"> /logs/agent/pi-events.jsonl 2> /logs/agent/pi-stderr.log"
        )
        return [ExecInput(command=cmd, env=env)]

    def populate_context_post_run(self, context: AgentContext) -> None:
        """Parse Pi's JSON event stream (and Copperline's JSONL trace) to populate Harbor metrics."""
        events_path = self.logs_dir / "pi-events.jsonl"
        decisions_path = self.logs_dir / "copperline-decisions.jsonl"

        n_input = 0
        n_cache = 0
        n_output = 0
        total_ref_cost = 0.0

        # Prefer Copperline's finalized decision records when present
        seen_decisions: dict[str, dict[str, Any]] = {}
        if decisions_path.exists():
            for line in decisions_path.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if rec.get("recordType") == "decision" and rec.get("decisionId"):
                    seen_decisions[rec["decisionId"]] = rec

        if seen_decisions:
            for rec in seen_decisions.values():
                usage = rec.get("actualUsage") or {}
                n_input += int(usage.get("inputUncached", 0)) + int(usage.get("cacheWrite", 0))
                n_cache += int(usage.get("cacheRead", 0))
                n_output += int(usage.get("output", 0))
                total_ref_cost += float(rec.get("actualRefUsd", 0.0))
        elif events_path.exists():
            for line in events_path.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                msg = ev.get("message") if isinstance(ev, dict) else None
                if isinstance(msg, dict) and msg.get("role") == "assistant" and isinstance(msg.get("usage"), dict):
                    u = msg["usage"]
                    n_input += int(u.get("input", 0)) + int(u.get("cacheWrite", 0))
                    n_cache += int(u.get("cacheRead", 0))
                    n_output += int(u.get("output", 0))
                    cost_obj = u.get("cost")
                    if isinstance(cost_obj, dict):
                        total_ref_cost += float(cost_obj.get("total", 0.0))

        context.n_input_tokens = n_input + n_cache
        context.n_cache_tokens = n_cache
        context.n_output_tokens = n_output
        context.cost_usd = round(total_ref_cost, 6)
