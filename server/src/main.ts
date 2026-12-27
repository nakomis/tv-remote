import { createApp } from './app.ts';
import { fileKeyStore, loadConfig } from './config.ts';
import { LgDriver } from './lg/lgDriver.ts';

const config = loadConfig(process.env);
const drivers = config.tvs.map((tv) => new LgDriver(tv, fileKeyStore(config.stateDir, tv.id)));
const app = createApp({ drivers, token: config.token });

for (const driver of drivers) driver.start();
app.listen(config.port, () => console.log(`Listening on ${config.port}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.close();
    app.closeAllConnections();
    void Promise.all(drivers.map((driver) => driver.stop())).then(() => process.exit(0));
  });
}
