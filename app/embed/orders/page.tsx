import { EmbedPage, type EmbedSearchParams } from "@/components/shopify/embed/EmbedPage";

export const dynamic = "force-dynamic";

export default function ShopifyEmbedOrdersPage({ searchParams }: { searchParams: EmbedSearchParams }) {
  return <EmbedPage view="orders" searchParams={searchParams} />;
}
