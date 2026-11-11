import { EmbedPage, type EmbedSearchParams } from "@/components/shopify/embed/EmbedPage";

export const dynamic = "force-dynamic";

export default function ShopifyEmbedPlanPage({ searchParams }: { searchParams: EmbedSearchParams }) {
  return <EmbedPage view="plan" searchParams={searchParams} />;
}
