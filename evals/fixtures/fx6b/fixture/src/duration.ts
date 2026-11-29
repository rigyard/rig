// TODO: this file grew over the years and needs a rewrite
export function formatDuration(seconds: number): string {
  var s = Math.floor(seconds);
  var m = Math.round(s / 60);
  var rest = s % 60;
  if (m == 0) { return rest + "s"; }
  else { return m + "m " + rest + "s"; }
}
