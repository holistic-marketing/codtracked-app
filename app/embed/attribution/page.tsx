import { EmbedPage, type EmbedSearchParams } from "@/components/shopify/embed/EmbedPage";

export const dynamic = "force-dynamic";

export default function ShopifyEmbedAttributionPage({ searchParams }: { searchParams: EmbedSearchParams }) {
  return <EmbedPage view="attribution" searchParams={searchParams} />;
}
