import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { auth, db, loginIdToShopEmail } from '../lib/firebase';
import { Shop } from '../types';

interface ShopAuthContextValue {
  user: User | null;
  shop: Shop | null;
  loading: boolean;
  authError: string | null;
  loginWithShopId: (loginId: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (newPassword: string) => Promise<void>;
}

const ShopAuthContext = createContext<ShopAuthContextValue>({
  user: null,
  shop: null,
  loading: true,
  authError: null,
  loginWithShopId: async () => {},
  logout: async () => {},
  changePassword: async () => {},
});

export const ShopAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }
    let unsubShop: (() => void) | null = null;

    const unsubAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      if (unsubShop) {
        unsubShop();
        unsubShop = null;
      }

      if (!firebaseUser) {
        setUser(null);
        setShop(null);
        setLoading(false);
        return;
      }

      setUser(firebaseUser);
      setLoading(true);
      setAuthError(null);

      try {
        const acctSnap = await getDoc(doc(db, 'shopAccounts', firebaseUser.uid));
        if (!acctSnap.exists()) {
          setAuthError('This account is not linked to any Gozi Partner Shop.');
          await signOut(auth);
          setShop(null);
          setLoading(false);
          return;
        }

        const acctData = acctSnap.data();
        if (acctData.isActive === false) {
          setAuthError('Your shop account has been deactivated by Gozi Admin.');
          await signOut(auth);
          setShop(null);
          setLoading(false);
          return;
        }

        const shopId = acctData.shopId as string;
        unsubShop = onSnapshot(
          doc(db, 'shops', shopId),
          (snap) => {
            if (snap.exists()) {
              const sData = { id: snap.id, ...(snap.data() as Omit<Shop, 'id'>) } as Shop;
              if (sData.isActive === false) {
                setAuthError('Your shop account has been deactivated by Gozi Admin.');
                signOut(auth).catch(() => {});
                setShop(null);
              } else {
                setShop(sData);
              }
            } else {
              setAuthError('Assigned shop record was not found.');
              setShop(null);
            }
            setLoading(false);
          },
          (err) => {
            setAuthError(err.message || 'Unable to load shop profile.');
            setLoading(false);
          }
        );
      } catch (err: any) {
        setAuthError(err?.message || 'Authentication verification failed.');
        setLoading(false);
      }
    });

    return () => {
      unsubAuth();
      if (unsubShop) unsubShop();
    };
  }, []);

  const loginWithShopId = async (loginId: string, password: string) => {
    setAuthError(null);
    const email = loginIdToShopEmail(loginId);
    await signInWithEmailAndPassword(auth, email, password);
  };

  const logout = async () => {
    await signOut(auth);
    setShop(null);
    setUser(null);
  };

  const changePassword = async (newPassword: string) => {
    if (!auth.currentUser) throw new Error('Not signed in');
    await updatePassword(auth.currentUser, newPassword);
  };

  return (
    <ShopAuthContext.Provider
      value={{
        user,
        shop,
        loading,
        authError,
        loginWithShopId,
        logout,
        changePassword,
      }}
    >
      {children}
    </ShopAuthContext.Provider>
  );
};

export const useShopAuth = () => useContext(ShopAuthContext);
