import { z } from 'zod';
import { MARKETPLACE_IDS } from '../provider/ebay/marketplaces.js';
import type { Services } from '../services/index.js';
import { writable } from '../util/types.js';

export interface ToolInvocationContext {
  readonly requestId: string;
  readonly principal: string;
}

export type ToolKind = 'read' | 'write';

export interface ToolDefinition<
  InputSchema extends z.ZodType = z.ZodType,
  OutputSchema extends z.ZodType = z.ZodType,
> {
  readonly name: string;
  readonly title: string;
  /** One-line description surfaced in tool listings and the OpenAPI summary. */
  readonly summary: string;
  /** Full description used by the model to decide when the tool applies. */
  readonly description: string;
  readonly kind: ToolKind;
  readonly inputSchema: InputSchema;
  readonly outputSchema: OutputSchema;
  readonly handler: (
    input: z.output<InputSchema>,
    services: Services,
    context: ToolInvocationContext,
  ) => Promise<z.output<OutputSchema>>;
}

/** Identity helper that preserves the concrete schema types when declaring a tool. */
const defineTool = <InputSchema extends z.ZodType, OutputSchema extends z.ZodType>(
  definition: ToolDefinition<InputSchema, OutputSchema>,
): ToolDefinition<InputSchema, OutputSchema> => definition;

/* ------------------------------------------------------------- input pieces */

const itemReference = z
  .string()
  .min(1)
  .max(2048)
  .describe(
    'An eBay listing URL (https://www.ebay.com/itm/407111131587, with or without an SEO slug or ' +
      'query string, on any eBay country site), an eBay app mobile share link ' +
      '(https://ebay.io/m/...), a bare numeric item id (407111131587), or a Browse API item id ' +
      '(v1|407111131587|0).',
  );

const marketplaceId = z
  .enum(MARKETPLACE_IDS)
  .describe(
    'eBay marketplace to query. Defaults to the marketplace implied by a supplied listing URL, ' +
      "otherwise the connector's configured default (usually EBAY_US).",
  );

const sort = z
  .enum(['bestMatch', 'newlyListed', 'priceAsc', 'priceDesc'])
  .default('bestMatch')
  .describe(
    "Result ordering. 'bestMatch' is eBay's relevance ranking; 'priceAsc' sorts by item price " +
      '(not delivered total), so compare estimatedDeliveredTotal yourself when shipping matters.',
  );

const searchLimit = z
  .number()
  .int()
  .min(1)
  .max(50)
  .default(20)
  .describe('Maximum listings to return. The connector clamps this to its configured maximum.');

const conditionsFilter = z
  .array(z.enum(['NEW', 'USED']))
  .max(2)
  .optional()
  .describe(
    "Broad condition filter. eBay's coarse filter only distinguishes NEW from USED; use " +
      'conditionIds for finer grades such as 3000 (Used) or 7000 (For parts or not working).',
  );

const conditionIdsFilter = z
  .array(z.string().regex(/^\d{1,6}$/))
  .max(10)
  .optional()
  .describe(
    'Precise eBay condition ids. Common values: 1000 New, 1500 New other/open box, 2000 ' +
      'Certified refurbished, 2500 Seller refurbished, 2750 Like new, 3000 Used, 4000 Very good, ' +
      '5000 Good, 6000 Acceptable, 7000 For parts or not working.',
  );

const countryCode = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'must be a two letter ISO 3166 country code')
  .describe('Two letter ISO 3166 country code, e.g. US or GB.');

const postalCodeInput = z
  .string()
  .trim()
  .regex(/\S/, 'must not be blank')
  .max(20)
  .describe(
    'Buyer postal code; improves shipping-cost accuracy. Requires deliveryCountry. ' +
      'Surrounding whitespace is trimmed. Omit this field rather than leaving it blank.',
  );

/** Buyer destination inputs, shared by every tool that reads shipping data. */
const destinationInputShape = {
  deliveryCountry: countryCode
    .optional()
    .describe(
      'Country the buyer wants delivery to. eBay quotes calculated shipping and delivery ' +
        'estimates for this destination.',
    ),
  deliveryPostalCode: postalCodeInput.optional(),
};

/**
 * eBay cannot resolve a postal code without the country it belongs to, so the pair is rejected at
 * the tool boundary rather than being sent as a destination that silently means nothing.
 */
const withDestinationRule = <
  T extends z.ZodType<{
    deliveryCountry?: string | undefined;
    deliveryPostalCode?: string | undefined;
  }>,
>(
  schema: T,
) =>
  schema.check((ctx) => {
    if (ctx.value.deliveryPostalCode !== undefined && ctx.value.deliveryCountry === undefined) {
      ctx.issues.push({
        code: 'custom',
        input: ctx.value,
        path: ['deliveryPostalCode'],
        message: 'deliveryPostalCode requires deliveryCountry to be supplied as well.',
      });
    }
  });

/* ----------------------------------------------------------- output schemas */

const moneySchema = z
  .object({
    value: z.number().describe('Numeric amount.'),
    currency: z.string().describe('ISO 4217 currency code.'),
  })
  .describe('A monetary amount as reported by eBay.');

const sellerSchema = z.object({
  username: z.string().optional(),
  feedbackPercentage: z.number().optional().describe('Positive feedback percentage, e.g. 99.4.'),
  feedbackScore: z.number().optional().describe('Total feedback count.'),
  sellerAccountType: z.string().optional(),
});

const locationSchema = z.object({
  city: z.string().optional(),
  stateOrProvince: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().optional(),
});

const shippingOptionSchema = z.object({
  type: z.string().optional(),
  serviceCode: z.string().optional(),
  carrierCode: z.string().optional(),
  costType: z.string().optional().describe("eBay's shipping cost type, e.g. FIXED or CALCULATED."),
  cost: moneySchema.optional(),
  additionalCostPerUnit: moneySchema.optional(),
  importCharges: moneySchema.optional(),
  fulfilledThrough: z.string().optional(),
  minEstimatedDeliveryDate: z.string().optional(),
  maxEstimatedDeliveryDate: z.string().optional(),
  freeShipping: z.boolean(),
});

const fulfillmentOptionSchema = z.object({
  type: z
    .enum(['SHIPPING', 'LOCAL_PICKUP'])
    .describe('How the buyer receives the item. A listing may offer both.'),
  available: z
    .boolean()
    .describe('False when eBay offers the method but not to the requested destination.'),
  shippingCost: moneySchema
    .optional()
    .describe('Cost of this method. Zero for local pickup; absent when eBay quoted no price.'),
  shippingCostKnown: z.boolean(),
  shippingCostRequiresLocation: z
    .boolean()
    .describe('True when a buyer country/postal code would let eBay quote a calculated price.'),
  serviceName: z.string().optional(),
  serviceCode: z.string().optional(),
  carrierCode: z.string().optional(),
  costType: z.string().optional().describe('e.g. FIXED or CALCULATED.'),
  fulfilledThrough: z.string().optional(),
  importCharges: moneySchema.optional(),
  additionalCostPerUnit: moneySchema.optional(),
  minEstimatedDeliveryDate: z.string().optional(),
  maxEstimatedDeliveryDate: z.string().optional(),
  unavailableReason: z.enum(['DESTINATION_NOT_SERVED']).optional(),
  source: z.string().optional().describe('The eBay payload field this option came from.'),
});

const fulfillmentDiagnosticsSchema = z
  .object({
    sourceFields: z.array(z.string()),
    deliveryOptionEnums: z.array(z.string()),
    pickupOptionsPresent: z.boolean(),
    destinationCountrySupplied: z.boolean(),
    destinationPostalCodeSupplied: z.boolean(),
    shipToLocationsEvaluated: z.boolean(),
    destinationExcludedByShipToLocations: z.boolean(),
    shippingOptionCount: z.number(),
    localPickupOptionCount: z.number(),
    classification: z.enum([
      'SHIPPING_COST_KNOWN',
      'SHIPPING_COST_REQUIRES_LOCATION',
      'SHIPPING_COST_UNKNOWN',
      'SHIPPING_UNAVAILABLE_TO_DESTINATION',
      'LOCAL_PICKUP_ONLY',
      'NO_FULFILLMENT_DATA',
    ]),
  })
  .describe("Why the connector classified the listing's fulfillment the way it did.");

/** The derived fulfillment fields shared by listings, search rows and variations. */
const fulfillmentFieldsShape = {
  fulfillmentOptions: z
    .array(fulfillmentOptionSchema)
    .describe(
      'Every fulfillment method eBay exposes. Shipping and local pickup can both be present; ' +
        'never treat them as mutually exclusive.',
    ),
  shippingAvailable: z.boolean(),
  localPickupAvailable: z.boolean(),
  localPickupOnly: z
    .boolean()
    .describe('True only when no shippable option exists for the requested destination.'),
  shippingCost: moneySchema
    .optional()
    .describe("Cheapest known shipped-delivery cost; never local pickup's zero cost."),
  shippingCostKnown: z.boolean(),
  shippingCostRequiresLocation: z
    .boolean()
    .describe(
      'True when shipping exists but eBay needs a buyer country/postal code to price it. ' +
        'This is not the same as shipping being unavailable.',
    ),
};

const returnTermsSchema = z.object({
  returnsAccepted: z.boolean().optional(),
  returnPeriodDays: z.number().optional(),
  refundMethod: z.string().optional(),
  returnMethod: z.string().optional(),
  returnShippingCostPayer: z.string().optional(),
  restockingFeePercentage: z.string().optional(),
});

const availabilitySchema = z.object({
  status: z.string().optional().describe('IN_STOCK or OUT_OF_STOCK.'),
  availableQuantity: z.number().optional(),
  soldQuantity: z
    .number()
    .optional()
    .describe(
      'Estimated sold quantity when eBay returns estimatedSoldQuantity for the active listing; not completed-listing history.',
    ),
  threshold: z.number().optional(),
  thresholdType: z.string().optional(),
  deliveryOptions: z.array(z.string()),
});

const itemAspectSchema = z.object({
  name: z.string(),
  value: z.string(),
});

const listingSchema = z
  .object({
    itemId: z.string().describe('Browse API item id, e.g. v1|407111131587|0.'),
    legacyItemId: z.string().optional().describe('Numeric eBay item id shown in listing URLs.'),
    itemGroupId: z
      .string()
      .optional()
      .describe(
        'Parent item group id when this listing is one variation of a multi-variation listing. ' +
          'Pass it to ebay_get_item_group to see the sibling variations.',
      ),
    itemGroupType: z
      .string()
      .optional()
      .describe("eBay's item group type, currently only SELLER_DEFINED_VARIATIONS."),
    title: z.string(),
    subtitle: z.string().optional(),
    shortDescription: z.string().optional(),
    itemWebUrl: z.string().optional().describe('Canonical eBay listing URL.'),
    itemAffiliateWebUrl: z.string().optional(),
    marketplaceId: z.string(),
    listingMarketplaceId: z.string().optional(),

    price: moneySchema.optional().describe('Buy It Now / start price.'),
    currentBidPrice: moneySchema.optional().describe('Current high bid, auctions only.'),
    minimumPriceToBid: moneySchema.optional(),
    unitPrice: moneySchema.optional(),
    unitPricingMeasure: z.string().optional(),
    originalPrice: moneySchema.optional().describe('Strike-through price when discounted.'),
    discountPercentage: z.string().optional(),

    buyingOptions: z.array(z.string()).describe('FIXED_PRICE, AUCTION, BEST_OFFER, CLASSIFIED_AD.'),
    isAuction: z.boolean(),
    isFixedPrice: z.boolean(),
    acceptsBestOffer: z.boolean(),
    bidCount: z.number().optional(),
    uniqueBidderCount: z.number().optional(),
    reservePriceMet: z.boolean().optional(),

    itemCreationDate: z.string().optional(),
    itemEndDate: z
      .string()
      .optional()
      .describe('ISO 8601 UTC end time; absent for most GTC listings.'),
    secondsRemaining: z
      .number()
      .optional()
      .describe('Seconds until itemEndDate. Negative once the listing has ended.'),
    ended: z.boolean(),
    availabilityStatus: z.string().optional(),
    active: z
      .boolean()
      .describe('False when the listing has ended or is out of stock; do not treat it as buyable.'),

    condition: z.string().optional(),
    conditionId: z.string().optional(),
    conditionDescription: z.string().optional().describe("The seller's free-text condition notes."),

    seller: sellerSchema,
    itemLocation: locationSchema,

    shippingOptions: z
      .array(shippingOptionSchema)
      .describe('Raw eBay shipping quotes, local-pickup rows included. Prefer fulfillmentOptions.'),
    ...fulfillmentFieldsShape,
    minEstimatedDeliveryDate: z.string().optional(),
    maxEstimatedDeliveryDate: z.string().optional(),
    lowestShippingCost: moneySchema
      .optional()
      .describe('Alias of shippingCost, kept for backwards compatibility.'),
    estimatedDeliveredTotal: moneySchema
      .optional()
      .describe(
        'Current price (or current bid for auctions) plus the cheapest known shipped-delivery ' +
          'cost. Absent when the shipped cost is unknown, e.g. calculated shipping with no ' +
          'buyer location; local pickup never contributes a zero cost here.',
      ),
    shipsToCountries: z.array(z.string()),
    fulfillmentDiagnostics: fulfillmentDiagnosticsSchema,

    returnTerms: returnTermsSchema.optional(),
    availability: availabilitySchema.optional(),

    categoryId: z.string().optional(),
    categoryPath: z.string().optional().describe('Pipe separated category breadcrumb.'),
    categoryIdPath: z.string().optional(),
    leafCategoryIds: z.array(z.string()),

    itemSpecifics: z.array(itemAspectSchema).describe("eBay's structured item specifics."),
    productIdentifiers: z.object({
      epid: z.string().optional().describe('eBay catalogue product id.'),
      brand: z.string().optional(),
      mpn: z.string().optional(),
      gtin: z.string().optional(),
    }),

    imageUrl: z.string().optional(),
    additionalImageUrls: z.array(z.string()),

    topRatedBuyingExperience: z.boolean().optional(),
    qualifiedPrograms: z.array(z.string()).describe('e.g. AUTHENTICITY_GUARANTEE, EBAY_PLUS.'),
    adultOnly: z.boolean().optional(),
    lotSize: z.number().optional(),
    sellerItemRevision: z.string().optional(),
  })
  .describe('A normalised eBay listing.');

const listingSummarySchema = z
  .object({
    itemId: z.string(),
    legacyItemId: z.string().optional(),
    itemGroupId: z
      .string()
      .optional()
      .describe(
        'Item group id when this row is a multi-variation listing. Retrieve it with ' +
          'ebay_get_item_group; it is not a single purchasable item.',
      ),
    itemGroupType: z
      .string()
      .optional()
      .describe(
        'Present only for multi-variation listings (SELLER_DEFINED_VARIATIONS). When set, use ' +
          'ebay_get_item_group with itemGroupId instead of ebay_get_listing with itemId.',
      ),
    title: z.string(),
    itemWebUrl: z.string().optional(),
    itemAffiliateWebUrl: z.string().optional(),
    price: moneySchema.optional(),
    currentBidPrice: moneySchema.optional(),
    bidCount: z.number().optional(),
    buyingOptions: z.array(z.string()),
    isAuction: z.boolean(),
    isFixedPrice: z.boolean(),
    acceptsBestOffer: z.boolean(),
    condition: z.string().optional(),
    conditionId: z.string().optional(),
    seller: sellerSchema,
    itemLocation: locationSchema,
    ...fulfillmentFieldsShape,
    minEstimatedDeliveryDate: z.string().optional(),
    maxEstimatedDeliveryDate: z.string().optional(),
    lowestShippingCost: moneySchema.optional(),
    estimatedDeliveredTotal: moneySchema.optional(),
    itemCreationDate: z.string().optional(),
    itemEndDate: z.string().optional(),
    secondsRemaining: z.number().optional(),
    ended: z.boolean(),
    active: z.boolean(),
    categoryIds: z.array(z.string()),
    epid: z.string().optional(),
    imageUrl: z.string().optional(),
    marketplaceId: z.string(),
  })
  .describe('A normalised eBay search result row.');

const referenceSchema = z.object({
  legacyItemId: z.string().optional(),
  itemId: z.string().optional(),
  legacyVariationId: z.string().optional(),
  marketplaceId: z.string().optional(),
  sourceUrl: z.string().optional(),
});

const itemGroupVariationSchema = z.object({
  itemId: z
    .string()
    .describe('RESTful Browse item id of this variation; pass it to ebay_get_listing as-is.'),
  legacyItemId: z.string().optional(),
  title: z.string(),
  itemWebUrl: z.string().optional(),
  price: moneySchema.optional(),
  currentBidPrice: moneySchema.optional(),
  buyingOptions: z.array(z.string()),
  condition: z.string().optional(),
  conditionId: z.string().optional(),
  itemSpecifics: z
    .array(itemAspectSchema)
    .describe('Item specifics for this variation, including the aspects that distinguish it.'),
  availability: availabilitySchema.optional(),
  availabilityStatus: z.string().optional(),
  active: z.boolean(),
  seller: sellerSchema,
  shippingOptions: z.array(shippingOptionSchema),
  ...fulfillmentFieldsShape,
  minEstimatedDeliveryDate: z.string().optional(),
  maxEstimatedDeliveryDate: z.string().optional(),
  lowestShippingCost: moneySchema.optional(),
  estimatedDeliveredTotal: moneySchema.optional(),
  imageUrl: z.string().optional(),
});

const itemGroupSchema = z
  .object({
    itemGroupId: z.string(),
    itemGroupType: z.string().optional().describe('e.g. SELLER_DEFINED_VARIATIONS.'),
    title: z.string().optional().describe('Title shown on the item group page.'),
    imageUrl: z.string().optional(),
    marketplaceId: z.string(),
    items: z
      .array(itemGroupVariationSchema)
      .describe('Every individually purchasable variation eBay returned for the group.'),
    varyingAspects: z
      .array(z.string())
      .describe(
        'Item specific names whose values differ between the variations, e.g. ["Colour","Size"].',
      ),
    warnings: z.array(z.string()),
  })
  .describe('A normalised eBay multi-variation listing (item group).');

const itemGroupReferenceSchema = z.object({
  itemGroupId: z.string(),
  marketplaceId: z.string().optional(),
  sourceUrl: z.string().optional(),
});

/* -------------------------------------------------------------------- tools */

export const getListingTool = defineTool({
  name: 'ebay_get_listing',
  title: 'Get an eBay listing',
  summary: 'Retrieve one eBay listing by item id, listing URL, or eBay app mobile share link.',
  description:
    'Fetches the authoritative, structured data for a single eBay listing: price, current bid, ' +
    'shipping cost and estimated delivered total, auction status and time remaining, condition ' +
    "and the seller's condition notes, seller feedback, return policy, quantity, category, item " +
    'specifics and images. Use this whenever the user pastes an eBay link or item number, ' +
    'including an eBay app mobile share link such as https://ebay.io/m/... — it returns the ' +
    'actual listing from eBay, not a web page guess. If the id turns out to be a ' +
    'multi-variation listing (an item group parent), the response reports kind="itemGroup" and ' +
    'carries the group with every purchasable variation instead of a single listing. Only ' +
    'active-listing data is available; the connector cannot retrieve sold or completed prices.',
  kind: 'read',
  inputSchema: withDestinationRule(
    z.object({
      item: itemReference,
      marketplaceId: marketplaceId.optional(),
      ...destinationInputShape,
    }),
  ),
  outputSchema: z.object({
    kind: z
      .enum(['listing', 'itemGroup'])
      .describe(
        "'listing' when the id is a single purchasable item and `listing` is populated; " +
          "'itemGroup' when it is a multi-variation parent and `itemGroup` is populated instead.",
      ),
    listing: listingSchema.optional(),
    itemGroup: itemGroupSchema.optional(),
    reference: referenceSchema,
  }),
  handler: async (input, services) => {
    const resolved = await services.listings.resolveItem({
      item: input.item,
      ...(input.marketplaceId === undefined ? {} : { marketplaceId: input.marketplaceId }),
      ...(input.deliveryCountry === undefined ? {} : { deliveryCountry: input.deliveryCountry }),
      ...(input.deliveryPostalCode === undefined
        ? {}
        : { deliveryPostalCode: input.deliveryPostalCode }),
    });
    const { reference } = resolved;
    return {
      kind: resolved.kind,
      ...(resolved.kind === 'listing'
        ? { listing: writable(resolved.listing) }
        : { itemGroup: writable(resolved.itemGroup) }),
      reference: {
        ...(reference.itemId === undefined ? {} : { itemId: reference.itemId }),
        ...(reference.legacyItemId === undefined ? {} : { legacyItemId: reference.legacyItemId }),
        ...(reference.legacyVariationId === undefined
          ? {}
          : { legacyVariationId: reference.legacyVariationId }),
        ...(reference.marketplaceId === undefined
          ? {}
          : { marketplaceId: reference.marketplaceId }),
        ...(reference.sourceUrl === undefined ? {} : { sourceUrl: reference.sourceUrl }),
      },
    };
  },
});

export const getItemGroupTool = defineTool({
  name: 'ebay_get_item_group',
  title: 'Get an eBay multi-variation listing',
  summary: 'Retrieve every purchasable variation of an eBay multi-variation listing (item group).',
  description:
    'Fetches an eBay item group — a listing whose variations differ by colour, size, capacity, ' +
    'model and so on — through the official Browse API getItemsByItemGroup method. Returns each ' +
    'individually purchasable variation with its own RESTful itemId, title, price, condition, ' +
    'item specifics, availability, seller, shipping and image, plus the aspect names that ' +
    'distinguish the variations. Use it when ebay_search_listings returned a row with ' +
    'itemGroupType set, or when ebay_get_listing reported kind="itemGroup". Take a variation ' +
    "itemId from the result to fetch that single variation's full detail with ebay_get_listing.",
  kind: 'read',
  inputSchema: withDestinationRule(
    z.object({
      itemGroup: z
        .string()
        .min(1)
        .max(2048)
        .describe(
          'An eBay item group id (142373490668), the parent listing URL ' +
            '(https://www.ebay.com/itm/142373490668), an eBay app mobile share link ' +
            '(https://ebay.io/m/...), a Browse item id of one of the variations ' +
            '(v1|142373490668|623456789012), or an itemGroupHref containing item_group_id.',
        ),
      marketplaceId: marketplaceId.optional(),
      ...destinationInputShape,
    }),
  ),
  outputSchema: z.object({
    itemGroup: itemGroupSchema,
    reference: itemGroupReferenceSchema,
  }),
  handler: async (input, services) => {
    const { itemGroup, reference } = await services.listings.getItemGroup({
      itemGroup: input.itemGroup,
      ...(input.marketplaceId === undefined ? {} : { marketplaceId: input.marketplaceId }),
      ...(input.deliveryCountry === undefined ? {} : { deliveryCountry: input.deliveryCountry }),
      ...(input.deliveryPostalCode === undefined
        ? {}
        : { deliveryPostalCode: input.deliveryPostalCode }),
    });
    return {
      itemGroup: writable(itemGroup),
      reference: {
        itemGroupId: reference.itemGroupId,
        ...(reference.marketplaceId === undefined
          ? {}
          : { marketplaceId: reference.marketplaceId }),
        ...(reference.sourceUrl === undefined ? {} : { sourceUrl: reference.sourceUrl }),
      },
    };
  },
});

export const searchListingsTool = defineTool({
  name: 'ebay_search_listings',
  title: 'Search active eBay listings',
  summary: 'Search currently active eBay listings with structured filters.',
  description:
    'Structured keyword and filter search over **active** eBay listings using the official ' +
    'Browse API. Use it to survey what is on the market right now: current asking prices, ' +
    'auctions ending, condition mix and seller mix. Results never include sold or ended ' +
    'listings, so treat them as asking prices rather than realised prices. Every row reports ' +
    'whether it is still active.',
  kind: 'read',
  inputSchema: withDestinationRule(
    z.object({
      query: z
        .string()
        .min(1)
        .max(350)
        .optional()
        .describe(
          'Keywords, e.g. "sega saturn console japanese". Required unless categoryIds is set.',
        ),
      categoryIds: z
        .array(z.string().regex(/^\d{1,15}$/))
        .max(10)
        .optional()
        .describe('eBay category ids to restrict the search to.'),
      minPrice: z.number().min(0).max(1_000_000).optional().describe('Minimum item price.'),
      maxPrice: z.number().min(0).max(1_000_000).optional().describe('Maximum item price.'),
      currency: z
        .string()
        .regex(/^[A-Za-z]{3}$/)
        .optional()
        .describe('ISO 4217 currency for the price filter. Defaults to USD.'),
      conditions: conditionsFilter,
      conditionIds: conditionIdsFilter,
      auctionOnly: z.boolean().optional().describe('Return only auction listings.'),
      buyItNowOnly: z.boolean().optional().describe('Return only fixed-price listings.'),
      acceptsBestOfferOnly: z
        .boolean()
        .optional()
        .describe('Return only listings accepting offers.'),
      freeShippingOnly: z.boolean().optional().describe('Return only listings with free delivery.'),
      returnsAcceptedOnly: z
        .boolean()
        .optional()
        .describe('Return only listings that accept returns.'),
      itemLocationCountry: countryCode.optional().describe('Country the item is located in.'),
      ...destinationInputShape,
      sellers: z
        .array(z.string().max(64))
        .max(20)
        .optional()
        .describe('Restrict to these eBay seller usernames.'),
      excludeSellers: z.array(z.string().max(64)).max(20).optional(),
      excludeCategoryIds: z
        .array(z.string().regex(/^\d{1,15}$/))
        .max(10)
        .optional(),
      searchInDescription: z
        .boolean()
        .optional()
        .describe('Also match the listing description, not just the title. Requires query.'),
      marketplaceId: marketplaceId.optional(),
      sort,
      limit: searchLimit,
      offset: z.number().int().min(0).max(1000).default(0).describe('Pagination offset.'),
    }),
  ),
  outputSchema: z.object({
    listings: z.array(listingSummarySchema),
    total: z.number().optional().describe('Total matches eBay reports, which may exceed limit.'),
    limit: z.number(),
    offset: z.number(),
    appliedQuery: z.string().optional(),
    appliedFilter: z.string().optional().describe('The eBay filter expression actually sent.'),
    warnings: z.array(z.string()),
    activeOnly: z
      .boolean()
      .describe('Always true: the eBay Browse API only exposes currently active listings.'),
  }),
  handler: async (input, services) => {
    const result = await services.listings.searchListings(input);
    return {
      listings: writable(result.listings),
      ...(result.total === undefined ? {} : { total: result.total }),
      limit: result.limit,
      offset: result.offset,
      ...(result.appliedQuery === undefined ? {} : { appliedQuery: result.appliedQuery }),
      ...(result.appliedFilter === undefined ? {} : { appliedFilter: result.appliedFilter }),
      warnings: [...result.warnings],
      activeOnly: true,
    };
  },
});

export const findSimilarListingsTool = defineTool({
  name: 'ebay_find_similar_listings',
  title: 'Find comparable active listings',
  summary: 'Find active comparables from an eBay item id, listing URL, or mobile share link.',
  description:
    'Takes an eBay listing URL, eBay app mobile share link (https://ebay.io/m/...), or item id, ' +
    'then derives a search strategy from that listing (its ' +
    'catalogue product id, GTIN or MPN where eBay has one, otherwise its distilled title ' +
    'keywords, category and identifying item specifics) and returns comparable **active** ' +
    'listings. Use it to establish what similar items are currently asking. The returned ' +
    'strategy and query tell you how the comparables were found, so you can judge how tight the ' +
    'match is. These are asking prices, not sold prices.',
  kind: 'read',
  inputSchema: z.object({
    item: itemReference,
    marketplaceId: marketplaceId.optional(),
    matchCondition: z
      .boolean()
      .default(false)
      .describe('Restrict comparables to the same broad condition (new vs used) as the source.'),
    sameCategoryOnly: z
      .boolean()
      .default(true)
      .describe("Restrict comparables to the source listing's eBay category."),
    auctionOnly: z.boolean().optional(),
    buyItNowOnly: z.boolean().optional(),
    sort,
    limit: searchLimit,
  }),
  outputSchema: z.object({
    source: listingSchema,
    strategy: z
      .enum(['epid', 'gtin', 'mpn', 'keywords'])
      .describe('How comparables were found, most precise (epid) to loosest (keywords).'),
    appliedQuery: z.string().optional(),
    appliedFilter: z.string().optional(),
    comparables: z.array(listingSummarySchema),
    totalMatches: z.number().optional(),
    notes: z.array(z.string()),
    activeOnly: z.boolean(),
  }),
  handler: async (input, services) => {
    const result = await services.comparison.findSimilarListings(input);
    return {
      source: writable(result.source),
      strategy: result.strategy,
      ...(result.appliedQuery === undefined ? {} : { appliedQuery: result.appliedQuery }),
      ...(result.appliedFilter === undefined ? {} : { appliedFilter: result.appliedFilter }),
      comparables: writable(result.comparables),
      ...(result.totalMatches === undefined ? {} : { totalMatches: result.totalMatches }),
      notes: [...result.notes],
      activeOnly: true,
    };
  },
});

export const compareListingsTool = defineTool({
  name: 'ebay_compare_listings',
  title: 'Compare eBay listings',
  summary: 'Compare eBay item ids, listing URLs, or mobile share links side by side.',
  description:
    'Accepts two or more eBay listing URLs, eBay app mobile share links such as ' +
    'https://ebay.io/m/..., or item ids, fetches each one from the official Browse API and ' +
    'returns a normalised side-by-side comparison: item price, shipping, ' +
    'estimated delivered total, condition and condition notes, buying format, bid count and ' +
    'auction end, seller reputation, return terms, location, item specifics and images, plus a ' +
    'plain-language list of what actually differs. The connector supplies data only and makes ' +
    'no buy or bid recommendation.',
  kind: 'read',
  inputSchema: z.object({
    items: z
      .array(itemReference)
      .min(2)
      .max(20)
      .describe('Two or more eBay listing URLs, mobile share links, or item ids to compare.'),
    marketplaceId: marketplaceId.optional(),
  }),
  outputSchema: z.object({
    listings: z.array(
      z.object({
        itemId: z.string(),
        legacyItemId: z.string().optional(),
        title: z.string(),
        url: z.string().optional(),
        marketplaceId: z.string(),
        price: moneySchema.optional(),
        currentBidPrice: moneySchema.optional(),
        lowestShippingCost: moneySchema.optional(),
        estimatedDeliveredTotal: moneySchema.optional(),
        buyingOptions: z.array(z.string()),
        isAuction: z.boolean(),
        acceptsBestOffer: z.boolean(),
        bidCount: z.number().optional(),
        itemEndDate: z.string().optional(),
        secondsRemaining: z.number().optional(),
        active: z.boolean(),
        condition: z.string().optional(),
        conditionId: z.string().optional(),
        conditionDescription: z.string().optional(),
        sellerUsername: z.string().optional(),
        sellerFeedbackPercentage: z.number().optional(),
        sellerFeedbackScore: z.number().optional(),
        itemLocation: locationSchema,
        returnsAccepted: z.boolean().optional(),
        returnPeriodDays: z.number().optional(),
        itemSpecifics: z.array(itemAspectSchema),
        imageUrl: z.string().optional(),
        additionalImageUrls: z.array(z.string()),
      }),
    ),
    differences: z.array(z.string()).describe('Plain-language description of what varies.'),
    unavailableCount: z
      .number()
      .describe('How many of the compared listings are no longer active.'),
    disclaimer: z.string(),
  }),
  handler: async (input, services) => {
    const result = await services.comparison.compareListings(input);
    return {
      listings: writable(result.listings),
      differences: [...result.differences],
      unavailableCount: result.unavailableCount,
      disclaimer: result.disclaimer,
    };
  },
});

export const toolDefinitions = [
  getListingTool,
  getItemGroupTool,
  searchListingsTool,
  findSimilarListingsTool,
  compareListingsTool,
] as const satisfies readonly ToolDefinition[];
