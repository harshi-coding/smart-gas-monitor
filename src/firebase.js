
import { initializeApp } from "firebase/app";
import { getDatabase } from "firebase/database";
import { getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyA7jq5mRUkLnT97VJoieskxye6gbWRr2S0",
  authDomain: "smart-gas-safety-system-f762c.firebaseapp.com",
  databaseURL:
    "https://smart-gas-safety-system-f762c-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "smart-gas-safety-system-f762c",
  storageBucket: "smart-gas-safety-system-f762c.firebasestorage.app",
  messagingSenderId: "170366726571",
  appId: "1:170366726571:web:4ff03ed5a325bd55be62ee",
  measurementId: "G-4KME1CF8D2"
};

const app = initializeApp(firebaseConfig);

const database = getDatabase(app);
const auth = getAuth(app);

export { app, database, auth };
