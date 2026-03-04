import { initializeApp, getApps } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyBobE0USzMg0_0nK6h34OoOi1N159ZrDlw",
  authDomain: "sinovalink.firebaseapp.com",
  projectId: "sinovalink",
  storageBucket: "sinovalink.firebasestorage.app",
  messagingSenderId: "535670397178",
  appId: "1:535670397178:web:24caa2e735644621419143"
};

const app  = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db   = getFirestore(app);
