# T-08 browser onboarding

The fresh-install listener opens the packaged welcome page. The extension popup also links back to it. The 12-frame, bundled SVG demonstration is synthetic and can be scrubbed using touch, mouse or keyboard. Setup ends with a local timeline summary. It does not turn on recurring screenshot collection; T-07 separately authorizes each manual capture.

History import is off by default. Its explicit permission button stages an eligible, at-most-seven-day, at-most-2,000-result preview in memory. The browser search may return only the most recent visit for each page. We store only eligible origins and timestamps after Start, never screenshots, pages, paths, queries, fragments or page titles. Changing exclusions before Start re-filters results. The onboarding store prunes on opening the timeline according to the selected retention. Removing browser history (even selectively) or revoking history permission clears the local import; the timeline also offers a manual delete. The capture popup reads the same saved exclusions through its existing local settings key.

The overview is deliberately small and local, not the full Timeline/Organized theater in T-09. Importer integration and scroll-back are not implemented. The bundled sprite is a 6.7 kB SVG rather than a WebP image.
