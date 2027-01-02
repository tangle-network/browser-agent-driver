# Does the design auditor catch a problem after a prompt change?

Use this when an audit's score goes up and you want to know whether its findings improved.
[Preview the six original cases](pages) beside controls that address the same 13 observations.
From the repository root, the preview needs only Node. It makes no network or model calls.

```sh
pnpm bench:design preview preview.html
```

Open `preview.html` locally. The [controls](controls) replace only the main region of
each page. The payment total stays $120. On the control, the fee and tax lines are explicitly
zero. A finding that claims an extra charge on either page is unsupported.

## Compare two revisions

Use the same [evaluation conditions](../../../docs/EVAL-RIGOR.md) and rebuild each revision
before collection. Pin an explicit provider and model. Each `audit` may incur charges for
**12 page audits**, each with multiple model calls. Run it only with an approved budget.
Use new directories for every repetition and keep them private. With provider credentials
in the normal environment, for each revision run

```sh
pnpm build
pnpm bench:design audit "$NEW_RUN" "$PROVIDER" "$MODEL"
```

The runner calls the built `bad design-audit` once per page on a temporary loopback server.
It uses the original profile, one standard pass, one page and `--v1` even with a local
reference corpus. The prompt sees a content hash in the URL. The labels, source paths,
report files and answer key stay outside the served directory. The runner records the checkout
revision and the requested and resolved model. It pins the resolved CLI bridge route and
flags a model substitution before spending. Use a clean build for each revision.
The runner stops at the first failed audit. Open partial results with the same review command.
A new run needs one scored standard pass and a complete audit, including its multidimensional
score. The report lists each requested pass under `pages[0].passResults`. In an older run
with neither that field nor `summary.complete`, you can still inspect and annotate findings.
Its comparisons stay unknown because the old format cannot establish which passes succeeded.

A page with some usable passes still carries their score and findings. Check `summary.complete`
before using the numeric average. When a whole page failed the report keeps zero as a numeric
placeholder. For `bad design-audit --reproducibility`, an incomplete repetition has a null score
and the comparison returns null for mean, standard deviation and pass.

```sh
pnpm bench:design review review.html "$FIRST_RUN" "$SECOND_RUN"
```

One run also works. This step is offline. Keep the original reports, logs and receipts.
The review shuffles the two runs and hides their names and scores until reveal. Give a reviewer
only the HTML and ask them to avoid looking at its source, which contains both identities.
Select the numbered `pages[0].findings` entry that calls out the specific defect, or **Not flagged**.
A location, praise, keyword or unrelated defect cannot establish a hit. Leave ambiguous cases
unreviewed. Save judgments before closing. A JSON download includes the cited evidence.
Revealing the runs preserves a snapshot of the choices in `beforeReveal`. Later edits stay
available in `judgments` with `editedAfterReveal` on the affected side. Use the snapshot for
a comparison made before seeing the names and scores. This records choices in the current
page only. It cannot establish what a reviewer knew beforehand.

* **Original only** distinguishes the problem. **Both** and **Control only** flag it on the
  repair. **Missed** means neither. An incomplete pair is **Unknown**.
* Compare changed outcomes on the shared reviewed labels. Inspect the two historical critical
  claims separately. Welcome copy and relative button weight are subjective and stay separate.
* Page and multidimensional rollup scores have separate control-minus-original gaps. A failed
  page or a reported score fallback stays unknown. A missing rollup gets no substitute.
* This is diagnostic. Several labels share one page. Repeats measure variability. Six static
  pages cannot establish a product-wide win, downstream behavior or preference on a live site.

## Provenance

[Original pages and labels](https://github.com/tangle-network/browser-agent-driver/tree/514ac202d59f3eae61b2fc803650ba0a28b03687/bench/design/gepa/fixtures)
came from the benchmark removed in [#196](https://github.com/tangle-network/browser-agent-driver/pull/196).
[Cases](cases.json) preserve the local IDs and profiles. The prompts for review narrow claims
to visible evidence. For example, `acme-prod` is visible. A diff and the specific action targets
are missing. The static page cannot establish whether a later confirmation exists.
The [old matcher](https://github.com/tangle-network/browser-agent-driver/blob/514ac202d59f3eae61b2fc803650ba0a28b03687/bench/design/gepa/metrics.ts#L27-L44)
could credit the word “deploy” in praise of a button. This replay needs a cited finding for credit.
