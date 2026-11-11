import { EmbedPage, type EmbedSearchParams } from "@/components/shopify/embed/EmbedPage";

export const dynamic = "force-dynamic";

export default function ShopifyEmbedCodPage({ searchParams }: { searchParams: EmbedSearchParams }) {
  return <EmbedPage view="cod" searchParams={searchParams} />;
}
