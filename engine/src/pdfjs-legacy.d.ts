/**
 * pdfjs-dist publishes types only for its main entry. The legacy build is
 * the same API compiled for Node; alias its types to the main declaration.
 */
declare module "pdfjs-dist/legacy/build/pdf.mjs" {
  export * from "pdfjs-dist";
}
