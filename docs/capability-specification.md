# eBay marketplace behavior specification

This is an advisory observation of repository main at
`20d48fc8bc08abf78e6d3a9709e089bf47993107` (package `0.1.0`), not a new product decision,
release, or claim of live eBay availability. It follows the reviewed
[Platform pilot](https://github.com/ashergarland/agent-tool-platform/blob/2f49714c158fc846895ea4081b7e2891c3c6b5e0/docs/documentation-driven-development.md)
and [capability example](https://github.com/ashergarland/agent-tool-server-template/blob/ea7c240097b54c395f0da9812bcf33a639d2bf28/docs/capability-specification.md);
neither is a dependency. The eBay repository maintainers own all rules below. The
[tool definitions](../src/tools/definitions.ts) are the maintained input/output schemas; the
[README](../README.md#capabilities) documents existing marketplace policy. Tests are evidence,
not owner approval. Do not reuse a rule ID for a different rule; retain replaced rules and link
their successors.

Lifecycle (`unassigned`, `proposed`, `supported`, `deprecated`, `retired`) is independent of
evidence (`verified`, `partial`, `missing`). All observations below are **unassigned / partial**:
owner approval has not been established, and fixtures cannot establish provider availability.
No behavior change is proposed by this document.

## Coverage map

| Local rule           | Public behavior                                          | Governing definitions and representative evidence                                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EBAY-LOOKUP-001      | Listing, seller information, groups and share references | [Definitions](../src/tools/definitions.ts), [listing service](../src/services/listings.ts), [registry tests](../tests/unit/registry.test.ts), [URL tests](../tests/unit/urls.test.ts), [share-link tests](../tests/unit/mobile-share-links.test.ts)                         |
| EBAY-SEARCH-001      | Active search, seller filters and pagination             | [Definitions](../src/tools/definitions.ts), [filters](../src/provider/ebay/filters.ts), [filter tests](../tests/unit/filters.test.ts), [provider tests](../tests/unit/provider.test.ts)                                                                                     |
| EBAY-COMPARE-001     | Active comparables and side-by-side comparison           | [Definitions](../src/tools/definitions.ts), [comparison service](../src/services/comparison.ts), [service tests](../tests/unit/services.test.ts), [registry tests](../tests/unit/registry.test.ts)                                                                          |
| EBAY-FULFILLMENT-001 | Destination, shipping, pickup and incomplete results     | [Definitions](../src/tools/definitions.ts), [fulfillment normalizer](../src/provider/ebay/fulfillment.ts), [fixture tests](../tests/unit/fulfillment.test.ts)                                                                                                               |
| EBAY-ACCESS-001      | Transports, readiness, failures and compliance callback  | [HTTP](../src/server/http.ts), [registry](../src/tools/registry.ts), [deployment contract](deployment-contract.md), [HTTP](../tests/integration/http.test.ts), [MCP](../tests/integration/mcp.test.ts), and [callback tests](../tests/integration/account-deletion.test.ts) |

## EBAY-LOOKUP-001 — Listing and group lookup

`ebay_get_listing` requires `item`; `ebay_get_item_group` requires `itemGroup`. Both strings
are 1–2,048 characters and accept numeric IDs, appropriate Browse IDs, listing URLs and eBay app
share links; group lookup also accepts an item-group href. Optional `marketplaceId` is the
[supported enum](../src/provider/ebay/marketplaces.ts); a URL can select its marketplace, otherwise
the configured default is `EBAY_US`. An explicit marketplace takes precedence. Optional
destination inputs are described under EBAY-FULFILLMENT-001.

Listing output is `kind`, `reference`, and either `listing` or `itemGroup`; structured eBay error
11006 with a usable group ID triggers group lookup. Group output contains `itemGroup` and
`reference`, including the variations eBay returned. Listing detail may include seller username,
feedback, price, condition, availability, shipping, returns and identifiers. There is no separate
seller-profile tool: seller lookup is through listing data or search's seller filters.
The [output schemas](../src/tools/definitions.ts) govern optional fields.

Numeric IDs use legacy lookup; Browse IDs remain Browse IDs. Share-link resolution is restricted
to allowlisted redirects, three hops and five seconds, without forwarding credentials. Invalid
references or unsupported marketplaces fail; use an accepted reference or explicit marketplace.
Provider results can be incomplete, ended or unavailable; a browser listing does not establish
Browse API access. See [identifier guidance](../README.md#item-identifiers-and-variation-groups),
[security](../README.md#authentication-and-security), and
[provider limitations](../README.md#provider-limitations-and-approval).

## EBAY-SEARCH-001 — Search and seller filters

`ebay_search_listings` accepts `query` (1–350 characters) and/or up to 10 numeric `categoryIds`;
at least one is needed. Optional filters are `minPrice`, `maxPrice` (0–1,000,000),
`currency` (default USD when pricing), `conditions`, `conditionIds`, `auctionOnly`,
`buyItNowOnly`, `acceptsBestOfferOnly`, `freeShippingOnly`, `returnsAcceptedOnly`,
`itemLocationCountry`, destination, `sellers`, `excludeSellers`, `excludeCategoryIds`,
`searchInDescription`, and `marketplaceId`. Seller lists allow up to 20 names of at most 64
characters; the provider also rejects filter delimiters. Details and all array constraints remain
in the linked schema and [filter builder](../src/provider/ebay/filters.ts).

`sort` defaults to `bestMatch` (also `newlyListed`, `priceAsc`, `priceDesc`); price sort is item
price, not delivered total. `limit` defaults to 20, accepts 1–50, and is clamped to the configured
maximum; `offset` defaults to 0 and accepts 0–1,000. Output includes `listings`, optional `total`,
`limit`, `offset`, applied query/filter, `warnings`, and `activeOnly: true`. `total` can exceed a
page; request another offset as needed. Empty results do not prove marketplace absence. Search
surveys active asking prices, not sold history or valuation. Invalid ranges, seller tokens,
conflicting auction/fixed-price flags, or description search without query fail as `bad_request`;
correct the input and retry.

## EBAY-COMPARE-001 — Comparables and comparison

`ebay_find_similar_listings` takes `item`, optional `marketplaceId`, `matchCondition` (default
false), `sameCategoryOnly` (default true), `auctionOnly`, `buyItNowOnly`, and the same sort and
limit defaults as search. It returns `source`, `strategy` (`epid`, `gtin`, `mpn`, or `keywords`),
optional applied query/filter and `totalMatches`, `comparables`, `notes`, and `activeOnly`. It tries broader
strategies when needed and excludes the source item. An empty result is not proof of no comparable
items; missing condition can prevent a requested condition filter.

`ebay_compare_listings` takes `items` (2–20 references) and optional `marketplaceId`. The configured
comparison maximum defaults to 8 and can reject a schema-valid larger request. It returns
side-by-side `listings`, `differences`, `unavailableCount`, and a disclaimer, not buy, bid or
valuation advice. Reduce the input count or correct invalid references on `bad_request`. Neither
tool accepts per-call destination fields; configured defaults apply. Both can require multiple
provider reads, and provider failures are not evidence that listings do not exist.

## EBAY-FULFILLMENT-001 — Destination and uncertainty

Listing, group and search accept optional `deliveryCountry` (two letters) and
`deliveryPostalCode` (trimmed, nonblank, at most 20 characters, requires country). Country is
uppercased; internal postal spaces are preserved. Omitted destination uses configured defaults;
explicit country without postal code does not inherit the default postal code. See
[configuration](../README.md#configuration) and [destination tests](../tests/unit/services.test.ts).

Shipping and local pickup may coexist. `shippingCost` and `estimatedDeliveredTotal` use known
shipped cost, never free pickup; an unknown shipped cost leaves the total absent. Diagnostics
distinguish missing location, withheld price, excluded destination, pickup-only and no data.
Search summaries can omit quotes; search does not enrich rows from detail. An explicit listing
lookup may supply more data, but cannot guarantee a quote. See the
[fulfillment policy and classifications](../README.md#fulfillment-shipping-and-local-pickup).

The normalizer bounds collected options to 20. These unresolved synthetic cases have unknown live
frequency and are not approved behavior changes: [#18](https://github.com/ashergarland/agent-tool-server-ebay/issues/18)
country names may suppress a valid quote; [#19](https://github.com/ashergarland/agent-tool-server-ebay/issues/19)
subnational exclusions may be confused with countries; [#20](https://github.com/ashergarland/agent-tool-server-ebay/issues/20)
pickup rows can fill the limit before a shipping quote. The issues propose alternatives and
regression cases; maintainers must resolve intent and coverage rather than treating either
implementation or proposed outcomes as approved.

## EBAY-ACCESS-001 — Operations and failure recovery

All five tools are read-only; calls can consume eBay quota and perform outbound OAuth, Browse GETs
and, for share links, restricted redirects. They do not buy, bid, list, revise or message. HTTP
tool calls, stdio MCP and stateless Streamable HTTP MCP share the registry; HTTP `/mcp` GET and
DELETE return 405. See [transports](../README.md#transports-and-endpoints),
[authentication and security](../README.md#authentication-and-security), and
[configuration](../README.md#configuration). Production requires credentials, caller
authentication, applicable eBay approval and account-deletion compliance. `/health` checks
process readiness, not provider readiness; provider verification is separate in the
[deployment contract](deployment-contract.md#verification-surfaces).

Registry validation rejects malformed inputs as `bad_request` and unknown tools as `not_found`;
outputs are validated too. eBay 401 maps to upstream error, 403 to `forbidden`, 404 to
`not_found`, 429 to `rate_limited`, and timeouts to `timeout`. Correct input or marketplace,
check credentials/approval, or retry transient failures as appropriate; see
[troubleshooting](../README.md#troubleshooting) and [error mapping](../src/provider/ebay/errors.ts).
Bounded retries and rate limits do not guarantee recovery.

The separately configured public account-deletion callback is not an agent tool. Operators must
register the exact endpoint and token or hold the required exemption. Verified notifications are
acknowledged; invalid signatures are rejected. The current deletion operation is a no-op because
the service stores no eBay user data; introducing persistence requires irreversible deletion
before shipping. The [compliance instructions](../README.md#ebay-marketplace-account-deletion-compliance)
and [deployment runbook](deployment.md#post-merge-production-activation-runbook) govern activation.
The only shared Platform mechanism relied on here is the pinned deployment-contract validation
described in the [deployment contract](deployment-contract.md#validate-from-the-exact-platform-source).

## Acceptance evidence and gaps

Examples are synthetic or fixture-backed observations at the revision above, not live calls.
The listing example returns item ID `v1|407111131587|0`; the group example includes variation
ID `v1|142373490668|623456789012`.

| Input / context                                                                      | Observable result                                                                             | Evidence                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listing `https://www.ebay.com/itm/407111131587` with fake provider                   | `kind: listing` with the item ID above                                                        | [Registry test](../tests/unit/registry.test.ts)                                                                                                                                           |
| Group `142373490668` with fake provider                                              | Two variations, including the variation ID above                                              | [Registry test](../tests/unit/registry.test.ts)                                                                                                                                           |
| Group `nintendo 64` or comparison with one item                                      | `bad_request`                                                                                 | [Registry test](../tests/unit/registry.test.ts)                                                                                                                                           |
| Search `{query: "ps2"}`                                                              | Provider receives limit 20, offset 0, `bestMatch`                                             | [Registry test](../tests/unit/registry.test.ts)                                                                                                                                           |
| Price bounds 10–50; seller `a_seller`                                                | Filter builder emits `price:[10..50],priceCurrency:USD` and `sellers:{a_seller}` respectively | [Filter tests](../tests/unit/filters.test.ts)                                                                                                                                             |
| Seller containing filter delimiters, inverted prices, or postal code without country | `bad_request`                                                                                 | [Filter tests](../tests/unit/filters.test.ts), [registry tests](../tests/unit/registry.test.ts)                                                                                           |
| Fixture D: $2.22 item, $5.48 shipping and free pickup                                | Both methods available; delivered total $7.70, not $2.22                                      | [Fixture](../tests/fixtures/fulfillment/d-shipping-and-free-pickup.json), [test](../tests/unit/fulfillment.test.ts)                                                                       |
| Fixture F: calculated shipping without postal code                                   | Shipping available, cost and delivered total absent, `SHIPPING_COST_REQUIRES_LOCATION`        | [Fixture](../tests/fixtures/fulfillment/f-calculated-without-postal-code.json), [test](../tests/unit/fulfillment.test.ts)                                                                 |
| Fixture I: incomplete search summary followed by detail                              | Summary has unknown cost; detail quotes $14.20 shipping and $89.20 delivered                  | [Summary](../tests/fixtures/fulfillment/i-search-summary-incomplete.json), [detail](../tests/fixtures/fulfillment/i-item-detail-complete.json), [test](../tests/unit/fulfillment.test.ts) |

Domain tests in this repository own marketplace behavior; transport samples do not prove every
domain case on every transport. Named gaps include live provider access and marketplace coverage,
shipping issues #18–#20, and owner lifecycle decisions for every rule. No provider, deployment,
or compliance activation was exercised by these fixtures.
