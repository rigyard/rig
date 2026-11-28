import { parsePrice } from "./price.ts";

for (const s of ["12", "0.5", "1,234.50"]) console.log(s, "->", parsePrice(s));
