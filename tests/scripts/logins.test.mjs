import { test } from "node:test";
import assert from "node:assert/strict";
import { lib } from "./helpers.mjs";

const { LOGIN_RE, loginsIn } = await lib("detectors/logins");
const tools = (text) => loginsIn(text).map((l) => l.command);

test("logins: interactive sign-ins and vault wrappers are found once each", () => {
  assert.deepEqual(tools("gh auth login && aws sso login"), [
    "gh auth login",
    "aws sso login",
  ]);
  assert.deepEqual(tools("op run -- npm test"), ["op run"]);
  assert.deepEqual(tools("aws-vault exec dev -- make test"), [
    "aws-vault exec",
  ]);
  assert.deepEqual(tools("vercel link"), ["vercel link"]);
});

test("logins: a token on the command line or stdin needs no person", () => {
  assert.deepEqual(tools("echo $T | gh auth login --with-token"), []);
  assert.deepEqual(
    tools("echo $P | docker login ghcr.io -u me --password-stdin"),
    [],
  );
  assert.deepEqual(tools("gcloud auth login --cred-file=key.json"), []);
  assert.ok(LOGIN_RE.test("gh auth login --with-token"));
});

test("logins: aws configure set|get|list and look-alikes aren't logins", () => {
  assert.deepEqual(tools("aws configure set region us-east-1"), []);
  assert.deepEqual(tools("aws configure list"), []);
  assert.deepEqual(tools("npm logout"), []);
  assert.deepEqual(tools("docker logs app"), []);
});
