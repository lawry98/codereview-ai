function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

module.exports = {
  port: Number(process.env.PORT) || 3000,
  geocoderUrl: required("GEOCODER_URL"),
  geocoderKey: required("GEOCODER_API_KEY"),
};
