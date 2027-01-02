---
"@tangle-network/browser-agent-driver": patch
---

Keep malformed design audit responses out of page scores and findings. Reports identify unscored passes. The reproducibility comparison leaves missing measurements unknown, and the paired review preserves the choices made before revealing the runs.

Honor `--no-open` and `--no-copy`. Keep static and live viewers running when the platform browser opener is unavailable.
