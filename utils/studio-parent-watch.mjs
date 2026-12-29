// Preloaded into the LumReels process. When the main app goes away, even by a crash
// or a closed window, the channel between the two closes and LumReels stops too.
process.on('disconnect', () => process.exit(0));
