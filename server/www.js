// www.odgra.dev and any other extra host: send the visitor to the same path on odgra.dev.
export default {
  fetch(req) {
    const u = new URL(req.url);
    return Response.redirect(`https://odgra.dev${u.pathname}${u.search}`, 301);
  },
};
