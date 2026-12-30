/** The service's answer to a request of the page, asked the way the page asks it. route.fetch() leaves Sec-Fetch-Site
 *  out, and without it GET /session gives no cookie: the page would be a program's, without Catalyst. */
export const asPage = (route) =>
  route.fetch({ headers: { ...route.request().headers(), "sec-fetch-site": "same-origin" } });
