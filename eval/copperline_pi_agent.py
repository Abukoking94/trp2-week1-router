"""
Custom Harbor Agent for Copperline Pi 1.8.0 Model-Routing Plugin.

Matches modern Harbor's `BaseInstalledAgent` contract (`install`, `run`, `populate_context_post_run`):
  1. Installs Node.js via Harbor's `nvm_node_install_snippet()` and pinned
     `@earendil-works/pi-coding-agent@1.8.0` inside the Harbor task container.
  2. Uploads `models/models.json`, `prices/prices.yaml`, `policy/policy.yaml`, and `plugin/`
     into `/opt/copperline-router` inside the container (and configures `PI_CODING_AGENT_DIR`).
  3. Runs Pi 1.8.0 non-interactively (`pi --print --mode json --session-dir ...`):
       - Config A (`pinned_A`):   --model google/gemini-3.5-flash
       - Config B (`pinned_B`):   --model google/gemini-3.5-flash-lite
       - Config Best (`routed`):  --extension /opt/copperline-router/plugin/src/index.ts --model copperline/auto
  4. Writes Copperline's JSONL decision trace directly to `<environment_logs_dir>/copperline-decisions.jsonl`
     so Harbor automatically preserves it alongside `result.json` as proof that the plugin loaded and routed.
"""

from __future__ import annotations

import json
import os
import shlex
import uuid
from pathlib import Path
from typing import Any

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO_ROOT = Path(__file__).resolve().parent.parent
PI_VERSION = "1.8.0"
PI_PACKAGE = "@earendil-works/pi-coding-agent"
REMOTE_ROUTER_DIR = "/opt/copperline-router"
REMOTE_PI_AGENT_DIR = "/opt/copperline-router/pi-agent"
NVM_NODE_SNIPPET = (
    'export NVM_DIR="$HOME/.nvm"; '
    'if [ ! -s "$NVM_DIR/nvm.sh" ]; then '
    "curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash; "
    "fi; "
    '. "$NVM_DIR/nvm.sh"; '
    "nvm install 22 && nvm use 22"
)


class CopperlinePiAgent(BaseInstalledAgent):
    """Harbor agent running pinned Pi 1.8.0 with Copperline's cache-aware routing extension."""

    def __init__(
        self,
        *args: Any,
        mode: str = "routed",  # "pinned_A" | "pinned_B" | "routed"
        engine: str = "rules",  # "rules" | "classifier"
        max_turns: int = 35,
        **kwargs: Any,
    ) -> None:
        super().__init__(*args, **kwargs)
        self.mode = str(mode)
        self.engine = str(engine)
        self.max_turns = int(max_turns)

    @staticmethod
    def name() -> str:
        return "copperline-pi"

    def get_version_command(self) -> str | None:
        return ". ~/.nvm/nvm.sh; pi --version"

    def parse_version(self, stdout: str) -> str:
        lines = [l.strip() for l in stdout.strip().splitlines() if l.strip()]
        return lines[-1] if lines else PI_VERSION

    def _effective_model(self) -> str:
        if self.model_name:
            return self.model_name
        if self.mode == "pinned_A":
            return "google/gemini-3.5-flash"
        if self.mode == "pinned_B":
            return "google/gemini-3.5-flash-lite"
        return "copperline/auto"

    async def install(self, environment: BaseEnvironment) -> None:
        """Install Node + pinned Pi 1.8.0 and upload Copperline plugin/config into the container."""
        await self.ensure_system_dependencies(environment, ("curl",))
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                f"{NVM_NODE_SNIPPET} && "
                f"npm install -g --ignore-scripts {PI_PACKAGE}@{PI_VERSION} && "
                "pi --version"
            ),
        )

        # Prepare directories for Copperline plugin & Pi models.json
        await self.exec_as_agent(
            environment,
            command=(
                f"mkdir -p {REMOTE_ROUTER_DIR}/plugin/src/engines "
                f"{REMOTE_ROUTER_DIR}/prices {REMOTE_ROUTER_DIR}/policy "
                f"{REMOTE_PI_AGENT_DIR}"
            ),
        )

        files_to_upload: list[tuple[Path, str]] = [
            (REPO_ROOT / "models" / "models.json", f"{REMOTE_PI_AGENT_DIR}/models.json"),
            (REPO_ROOT / "prices" / "prices.yaml", f"{REMOTE_ROUTER_DIR}/prices/prices.yaml"),
            (REPO_ROOT / "policy" / "policy.yaml", f"{REMOTE_ROUTER_DIR}/policy/policy.yaml"),
            (REPO_ROOT / "plugin" / "package.json", f"{REMOTE_ROUTER_DIR}/plugin/package.json"),
            (REPO_ROOT / "plugin" / "tsconfig.json", f"{REMOTE_ROUTER_DIR}/plugin/tsconfig.json"),
        ]
        for src_file in (REPO_ROOT / "plugin" / "src").rglob("*.ts"):
            rel = src_file.relative_to(REPO_ROOT)
            files_to_upload.append((src_file, f"{REMOTE_ROUTER_DIR}/{rel.as_posix()}"))

        for local_path, container_path in files_to_upload:
            if local_path.exists():
                await environment.upload_file(local_path, container_path)

        # Ensure `yaml` and `typebox` resolve cleanly from /opt/copperline-router/plugin
        await self.exec_as_agent(
            environment,
            command=(
                ". ~/.nvm/nvm.sh; "
                f"npm install --prefix {REMOTE_ROUTER_DIR}/plugin --no-audit --no-fund --omit=dev yaml"
            ),
        )

    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        model = self._effective_model()
        decisions_log = self.environment_logs_dir / "copperline-decisions.jsonl"
        events_log = self.environment_logs_dir / "pi-events.jsonl"
        stderr_log = self.environment_logs_dir / "pi-stderr.log"
        session_dir = self.environment_logs_dir / "pi" / "sessions"

        env: dict[str, str] = {
            "GEMINI_API_KEY": os.environ.get("GEMINI_API_KEY", ""),
            "OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", ""),
            "PI_CODING_AGENT_DIR": REMOTE_PI_AGENT_DIR,
            "COPPERLINE_ENGINE": self.engine,
            "COPPERLINE_POLICY_PATH": f"{REMOTE_ROUTER_DIR}/policy/policy.yaml",
            "COPPERLINE_PRICES_PATH": f"{REMOTE_ROUTER_DIR}/prices/prices.yaml",
            "COPPERLINE_DECISIONS_LOG": str(decisions_log),
        }
        if self.mode == "pinned_A":
            env["COPPERLINE_PIN_MODEL"] = "google/gemini-3.5-flash"
        elif self.mode == "pinned_B":
            env["COPPERLINE_PIN_MODEL"] = "google/gemini-3.5-flash-lite"

        ext_arg = (
            f"--extension {shlex.quote(f'{REMOTE_ROUTER_DIR}/plugin/src/index.ts')} "
            if self.mode == "routed"
            else ""
        )

        # Pass instruction via stdin (avoiding argv leakage, matching official Harbor Pi adapter)
        inst_var = f"PI_INST_{uuid.uuid4().hex}"
        env[inst_var] = instruction

        cmd = (
            f'inst_val="${inst_var}"; unset {inst_var}; '
            f". ~/.nvm/nvm.sh; "
            f'export NODE_PATH="$(npm root -g)/@earendil-works/pi-coding-agent/node_modules:$(npm root -g):${{NODE_PATH:-}}"; '
            f"mkdir -p {shlex.quote(str(session_dir))}; "
            f'printf "%s" "$inst_val" | '
            f"pi --print --mode json --session-dir {shlex.quote(str(session_dir))} "
            f"{ext_arg}"
            f"--model {shlex.quote(model)} "
            f"> {shlex.quote(str(events_log))} 2> {shlex.quote(str(stderr_log))}"
        )

        await self.exec_as_agent(environment, command=cmd, env=env)

    def populate_context_post_run(self, context: AgentContext) -> None:
        """Populate Harbor AgentContext tokens & reference cost from Copperline trace or Pi JSON events."""
        decisions_path = self.logs_dir / "copperline-decisions.jsonl"
        events_path = self.logs_dir / "pi-events.jsonl"

        n_input_uncached = 0
        n_cache = 0
        n_output = 0
        total_ref_cost = 0.0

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
                n_input_uncached += int(usage.get("inputUncached", 0)) + int(usage.get("cacheWrite", 0))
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
                if ev.get("type") != "message_end":
                    continue
                msg = ev.get("message")
                if isinstance(msg, dict) and msg.get("role") == "assistant" and isinstance(msg.get("usage"), dict):
                    u = msg["usage"]
                    n_input_uncached += int(u.get("input", 0)) + int(u.get("cacheWrite", 0))
                    n_cache += int(u.get("cacheRead", 0))
                    n_output += int(u.get("output", 0))
                    cost_obj = u.get("cost")
                    if isinstance(cost_obj, dict):
                        total_ref_cost += float(cost_obj.get("total", 0.0))

        context.n_input_tokens = n_input_uncached + n_cache
        context.n_cache_tokens = n_cache
        context.n_output_tokens = n_output
        context.cost_usd = round(total_ref_cost, 6)
