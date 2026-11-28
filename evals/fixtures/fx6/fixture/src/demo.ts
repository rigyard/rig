import { renderReport } from "./report.ts";

console.log(renderReport([{ name: "backup", seconds: 45 }, { name: "build", seconds: 90 }, { name: "deploy", seconds: 600 }]));
