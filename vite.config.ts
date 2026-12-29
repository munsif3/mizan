import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { offlineFiles } from "./scripts/offline-files.mjs";

export default defineConfig({
  plugins: [react(), offlineFiles()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: "firebase",
              test: /node_modules[\\/](@firebase|firebase)[\\/]/,
              priority: 30,
            },
            {
              name: "react",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
