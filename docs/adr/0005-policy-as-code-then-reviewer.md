# 0005 Policy as code first, a reviewer model second

**Decision.** A deterministic gate checks every output column against the data catalogue's
PII labels and every write for an approval step. A reviewer model then looks for PII the
catalogue does not label.

**Why.** Rules the code can check should never depend on a model noticing them. The catalogue
labels 85% of PII fields, so the remaining 15% need judgement.

**Evidence.** Held-out: without the gate 4.0% of apps ship a violation; without the reviewer
5.1%; with both, none.
