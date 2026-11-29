import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { readdirSync } from "node:fs";
import { resolve } from "path";
import { defineConfig, type ProxyOptions } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { serviceWorker } from "./vite/service-worker";

let devProxyServer = "http://localhost:8081";
if (process.env.DEV_PROXY_SERVER && process.env.DEV_PROXY_SERVER.length > 0) {
  console.log("Use devProxyServer from environment: ", process.env.DEV_PROXY_SERVER);
  devProxyServer = process.env.DEV_PROXY_SERVER;
}

// A backend that is down answers 502 here, as it would behind any reverse proxy. Vite's own
// answer is a 500, which the app could not tell apart from a server error.
const answerBadGatewayWhenDown: ProxyOptions["configure"] = (proxy) => {
  proxy.on("error", (_error, _request, response) => {
    if ("writeHead" in response && !response.headersSent) response.writeHead(502).end();
  });
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // Production builds only: the dev server runs without a service worker.
    serviceWorker({
      entry: "src/sw/sw.ts",
      publicDir: resolve(__dirname, "public"),
      locales: readdirSync(resolve(__dirname, "src/locales")).map((file) => file.replace(/\.json$/, "")),
    }),
  ],
  define: {
    // Changes with every build. Data the app kept in the browser is stamped with it, so a
    // new version never reads what another version wrote.
    __MEMOS_BUILD_ID__: JSON.stringify(Date.now().toString(36)),
  },
  server: {
    host: "0.0.0.0",
    port: 3001,
    proxy: {
      "^/api/sse": {
        target: devProxyServer,
        xfwd: true,
        // SSE requires no response buffering and longer timeout.
        timeout: 0,
        configure: answerBadGatewayWhenDown,
      },
      "^/api": {
        target: devProxyServer,
        xfwd: true,
        configure: answerBadGatewayWhenDown,
      },
      "^/memos.api": {
        target: devProxyServer,
        xfwd: true,
        configure: answerBadGatewayWhenDown,
      },
      "^/file": {
        target: devProxyServer,
        xfwd: true,
        configure: answerBadGatewayWhenDown,
      },
      // The app asks this to learn whether the server is there.
      "^/healthz": {
        target: devProxyServer,
        xfwd: true,
        configure: answerBadGatewayWhenDown,
      },
    },
  },
  resolve: {
    alias: {
      "@/": `${resolve(__dirname, "src")}/`,
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "utils-vendor",
              test: /node_modules[\\/](dayjs|lodash-es)([\\/]|$)/,
            },
            {
              name: "leaflet-vendor",
              test: /node_modules[\\/]leaflet([\\/]|$)/,
            },
          ],
        },
      },
    },
  },
});
