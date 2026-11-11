import { EmbedPage, type EmbedSearchParams } from "@/components/shopify/embed/EmbedPage";

export const dynamic = "force-dynamic";

export default function ShopifyEmbedHomePage({ searchParams }: { searchParams: EmbedSearchParams }) {
  return <EmbedPage view="home" searchParams={searchParams} />;
}
