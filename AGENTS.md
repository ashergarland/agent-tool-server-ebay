# Contributor guidance

Follow [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and the
[marketplace specification](docs/capability-specification.md). The documentation-driven
development pilot is advisory and does not replace existing checks or approvals.

Before implementing observable behavior changes, identify the owner and reviewed base, propose a
specification delta with concrete positive and negative acceptance examples, and surface disputed
intent for owner review. Verify the examples and update the specification and affected guidance in
the same PR. Record checks, evidence and gaps, and affected cross-repository owners and exact pins.
For no observable change, explain why and identify regression evidence. Do not treat tests alone
as approval or fixtures as proof of live provider availability.
