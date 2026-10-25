import {buildApp} from './app/build-app.js';
import {settings} from './config/env.js';
const app=buildApp();
app.listen({port:settings.port,host:'0.0.0.0'}).catch(err=>{app.log.error(err);process.exit(1);});
