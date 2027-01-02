---
"@tangle-network/browser-agent-driver": patch
---

Measure CSS fixes on the page that receives them. Agent round reports describe changes in finding counts. In both evolution modes, `evolve.json` now uses `null` for unavailable `beforeScore`, `afterScore` and `scoreHistory` measurements. A gap also makes `delta` null. Check these values before calculating improvements.
