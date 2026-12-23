// Runs while the page is still parsing, before the first paint.
//
// A new tab otherwise opens on the stylesheet's defaults: flat colour, default
// text colours and sizes, until the settings and the picture come back from
// storage, which is a frame or two after the page has already painted. Both are
// cached in localStorage (see settings.js) precisely so they can be read this
// early, which lets the first paint be the look you set up.
//
// This is a cache read, not a load: if it is missing or storage is blocked,
// everything still arrives the ordinary way, one frame later.
try {
    const root = document.documentElement;
    const wallpaper = localStorage.getItem("startpage.wallpaper");
    if (wallpaper) root.style.setProperty("--wallpaper", wallpaper);

    const look = JSON.parse(localStorage.getItem("startpage.look")) ?? {};
    for (const [name, value] of Object.entries(look)) {
        root.style.setProperty(name, value);
    }
} catch {
    // No localStorage (private mode, or storage blocked): nothing to apply.
}
