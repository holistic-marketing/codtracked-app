import type { DetailedHTMLProps, HTMLAttributes } from "react";

/** App Bridge web components used by the embedded app (loaded from Shopify's CDN). */
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "ui-nav-menu": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
