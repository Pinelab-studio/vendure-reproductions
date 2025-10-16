import { AdminUiPlugin } from "@vendure/admin-ui-plugin";
import { AssetServerPlugin } from "@vendure/asset-server-plugin";
import {
    DefaultLogger,
    LanguageCode,
    LogLevel,
    mergeConfig,
    Product
} from "@vendure/core";
import {
    createTestEnvironment,
    registerInitializer,
    SimpleGraphQLClient,
    SqljsInitializer,
    TestServer
} from "@vendure/testing";
import { gql } from "graphql-tag";
import path from "path";

/**
 * Reproduction of issue https://github.com/vendure-ecommerce/vendure/issues/3725
 * This issue causes Vendure to be slow when a product has relational custom fields, and has multiple languages.
 * The admin UI product listing seems to be slow when the resultset has a product that is in multiple channels and/or has multiple languages
 * 
 * This script creates 12 languages, and creates 100 test products, with 12 translations each.
 * It then fetches products with the "Product" query with filters, and calculates the average execution time.
 * Once with the relational custom field enabled, and once without.
 * 
 * Steps to reproduce the slow list query:
 *
 * 1. Run `npx tsx src/3725_slow_relational_custom_fields.ts`
 * 2. The average execution time will be logged to the console.
 * 3. Run the script again with `WITH_RELATIONAL_CUSTOM_FIELD=true npx tsx src/3725_slow_relational_custom_fields.ts`
 * 4. The average execution time is significantly slower with the relational custom field enabled
 * 
 * Local test results. Average of 50 product list queries.
 * - With relational custom field: ~200ms
 * - Without relational custom field: ~700ms
 * 
 */
let shopClient: SimpleGraphQLClient;
let adminClient: SimpleGraphQLClient;
let server: TestServer;
const languages = ["en", "nl", "de", "vi", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh"];
(async () => {
  const { testConfig } = require("@vendure/testing");
  // registerInitializer("postgres", new PostgresInitializer());
  registerInitializer("sqljs", new SqljsInitializer("__data__"));
  const config = mergeConfig(testConfig, {
    logger: new DefaultLogger({ level: LogLevel.Debug }),
    apiOptions: {
      adminApiPlayground: {},
      shopApiPlayground: {},
    },
    customFields: {
      // Relational custom field
        Product: process.env.WITH_RELATIONAL_CUSTOM_FIELD ? [
          {
            name: "relatedProducts",
            type: "relation",
            entity: Product,
            nullable: true,
            eager: false,
            list: true,
            public: true,
          },  
        ] : [],
    },
    plugins: [
      AssetServerPlugin.init({
        assetUploadDir: path.join(__dirname, "../__data__/assets"),
        route: "assets",
      }),
      // DefaultSearchPlugin,
      AdminUiPlugin.init({
        port: 3002,
        route: "admin",
      }),
    ],
  });
  ({ server, shopClient, adminClient } = createTestEnvironment(config));
  await server.init({
    initialData: {
      defaultLanguage: LanguageCode.en,
      defaultZone: "Europe",
      taxRates: [{ name: "Standard Tax", percentage: 20 }],
      shippingMethods: [],
      countries: [{ name: "Nederland", code: "NL", zone: "Europe" }],
      collections: [],
      paymentMethods: [],
    },
  });
  await adminClient.asSuperAdmin();

  // Set available languages to Vietnamese, Dutch, German, and English
  await setAvailableLanguages();

  // Create test products
  await createProducts(100);

  // Search products X times in a row and get the average execution time
  const averageExecutionTime = await getAverageExecutionTime(listProduct, 20);
  console.log(`Average execution time: ${averageExecutionTime}ms`);
})();

/**
 * Get the average execution time of a function when running it X times
 */
export async function getAverageExecutionTime(
  fn: () => Promise<void>,
  iterations: number
) {
  const startTime = performance.now();
  for (let i = 0; i < iterations; i++) {
    await fn();
  }
  const endTime = performance.now();
  return Math.round((endTime - startTime) / iterations);
}

/**
 * List products that match 'test' in the name or sku
 */
export function listProduct() {
  const searchTerm = "test";
  return adminClient.query(gql`
    {
      products(
        options: {
          filter: { name: { contains: "${searchTerm}" }, sku: { contains: "${searchTerm}" } }
        }
      ) {
        items {
          id
          nameand  
          variants {
            id
            name
            sku
          }
        }
      }
    }
  `);
}

/**
 * Create some test products, with a single variant
 */
export async function createProducts(count: number) {
  for (let i = 0; i < count; i++) {
    const productSlug = `test-product-${i}`;
    const variantSku = `test-variant-${i}`;
    const {
      createProduct: { id: productId },
    } = await adminClient.query(
      gql`
        mutation CreateProduct($input: CreateProductInput!) {
          createProduct(input: $input) {
            id
          }
        }
      `,
      {
        input: {
          enabled: true,
          translations: languages.map(language => ({
            languageCode: language,
            name: `${productSlug} - ${language}`,
            slug: `${productSlug}-${language}`,
            description: "<p>Pellentesque habitant morbi tristique senectus et netus et malesuada fames ac turpis egestas. Vestibulum tortor quam, feugiat vitae, ultricies eget, tempor sit amet, ante. Donec eu libero sit amet quam egestas semper. Aenean ultricies mi vitae est. Mauris placerat eleifend leo. Quisque sit amet est et sapien ullamcorper pharetra. Vestibulum erat wisi, condimentum sed, commodo vitae, ornare sit amet, wisi. Aenean fermentum, elit eget tincidunt condimentum, eros ipsum rutrum orci, sagittis tempus lacus enim ac dui. Donec non enim in turpis pulvinar facilisis. Ut felis. Praesent dapibus, neque id cursus faucibus, tortor neque egestas augue, eu vulputate magna eros eu erat. Aliquam erat volutpat. Nam dui mi, tincidunt quis, accumsan porttitor, facilisis luctus, metus</p>",
          })),
        },
      }
    );
    await adminClient.query(
      gql`
        mutation CreateProductVariants($input: [CreateProductVariantInput!]!) {
          createProductVariants(input: $input) {
            id
          }
        }
      `,
      {
        input: [
          {
            productId: productId,
            price: 3000,
            sku: variantSku,
            translations:languages.map(language => ({
                languageCode: language,
                name: `${variantSku} - ${language}`,
              })),
            stockLevels: [
              {
                stockLocationId: "T_1",
                stockOnHand: 0,
              },
            ],
            optionIds: [],
          },
        ],
      }
    );
  }
}

/**
 * Set available languages
 */
export async function setAvailableLanguages() {
  return adminClient.query(gql`
    mutation UpdateGlobalSettings($input: UpdateGlobalSettingsInput!) {
      updateGlobalSettings(input: $input) {
        ... on GlobalSettings {
          id
          availableLanguages
          trackInventory
          outOfStockThreshold
        }
      }
    }
  `, {
    input: {
      availableLanguages: languages,
    }
  });
}

