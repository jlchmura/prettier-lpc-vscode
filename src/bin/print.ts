#!/usr/bin/env node

import fs from "fs";
import { format } from "prettier";
import plugin, { LPCOptions } from "../plugin";

const code = fs.existsSync(process.argv[2])
  ? fs.readFileSync(process.argv[2], "utf-8")
  : process.argv.slice(2).join(" ").replace(/\\n/g, "\n");

const options: Partial<LPCOptions> = {
  parser: "lpc",
  plugins: [plugin],
  printWidth: 80,
  tabWidth: 2,
  useTabs: false,
};

process.stdout.write(format(code, options));
