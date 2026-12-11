import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    include: ["src/*.test.ts", "src/lib/**/*.test.ts", "src/lib/**/*.test.tsx", "src/components/*.test.tsx", "src/app/*.test.ts"],
    // The shared Xcite HTTP/2 dispatcher can report an informational socket
    // idle timeout after a suite has finished. It is not a test failure (the
    // tests themselves pass), so it must not fail the run.
    onUnhandledError(error) {
      if ((error as { code?: string } | null)?.code === "UND_ERR_INFO") return false;
    },
  },
});
