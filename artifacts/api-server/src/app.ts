import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import adminRouter from "./routes/admin";
import miniAppRouter from "./routes/miniapp";
import billingApiRouter from "./routes/billingApi";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Railway may probe the service at "/" and bot users open the public domain
// directly. Keep the admin login available there as well as under /api.
app.use("/", miniAppRouter);
app.use("/", adminRouter);
app.use("/", billingApiRouter);
app.use("/api", router);

export default app;
