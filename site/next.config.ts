import type { NextConfig } from "next";

/**
 * The engine and the API are workspace TypeScript, not published packages,
 * so Next has to compile them rather than expect a build output.
 */
const config: NextConfig = {
  transpilePackages: ["@inspectmylease/engine", "@inspectmylease/api"],
  /**
   * Node libraries that must stay OUT of the bundle and be required at
   * runtime instead.
   *
   * `pdfjs-dist` is listed as a dependency of this package as well as the
   * engine's, and that is load-bearing rather than tidiness: installed only
   * under `engine/node_modules` it does not resolve from here, so Next
   * bundles it anyway, and pdfjs then looks for its worker beside its own
   * compiled chunk where nothing was emitted. Every PDF fails with "This
   * file could not be read as a PDF" while parsing fine outside the bundle.
   */
  serverExternalPackages: ["pdfjs-dist", "postgres", "mammoth"],

  /**
   * `web/sample-report.json` lives outside this app's directory and is read
   * at request time, so Next has to be told to ship it. Without this the
   * landing page still looks right — it is prerendered at build time, when
   * the file is there — while `/sample` and `/sample-report.json` 404 in
   * production only. A build-time-versus-request-time difference is a
   * miserable thing to debug, so it is pinned here.
   */
  outputFileTracingIncludes: {
    "/sample": ["../web/sample-report.json"],
    "/sample-report.json": ["../web/sample-report.json"],
    "/": ["../web/sample-report.json"],
    /**
     * The analyze route needs pdfjs's worker as well as the sample.
     *
     * `serverExternalPackages` keeps pdfjs out of the bundle, which is what
     * fixes it locally — but pdfjs loads its worker through a DYNAMIC
     * import, and Next's file tracing only follows static ones. So the
     * worker is left out of the serverless function and every PDF fails
     * with `pdf_parse_failed` in production while working on a laptop.
     *
     * The whole legacy build is included rather than the worker alone,
     * because which of those files pdfjs reaches for is its business, not
     * ours, and getting it wrong fails the same silent way.
     */
    "/api/[...path]": [
      "../web/sample-report.json",
      // The pdf worker is NOT listed here. outputFileTracingIncludes would
      // not carry it by any spelling that was tried; lib/pdf.ts reaches it
      // through `new URL(..., import.meta.url)` instead, which the tracer
      // does follow.
    ],
  },
};

export default config;
