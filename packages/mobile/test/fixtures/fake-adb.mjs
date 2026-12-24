// adb falso para probar el ejecutor real: node fake-adb.mjs <modo> <args...>
import { Buffer } from 'node:buffer';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { setInterval } from 'node:timers';

const [mode, ...args] = process.argv.slice(2);

switch (mode) {
  case 'echo':
    process.stdout.write(JSON.stringify(args));
    break;
  case 'binary':
    process.stdout.write(Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)));
    break;
  case 'png':
    process.stdout.write(Buffer.from(args.at(-1) === '-p' ? process.env.FAKE_PNG_BASE64 ?? '' : '', 'base64'));
    break;
  case 'exit':
    process.stderr.write("error: device 'emulator-5554' not found\n");
    process.exitCode = 1;
    break;
  case 'hang':
    writeFileSync(args[0], String(process.pid));
    setInterval(() => {}, 1000);
    break;
  case 'flood':
    process.stdout.write('x'.repeat(100_000));
    break;
}
