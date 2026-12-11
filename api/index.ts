import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

dotenv.config();

type PackageId = '1m' | '2m' | '3m';

interface PackagePricingConfig {
  bkashNumber: string;
  nagadNumber: string;
  price1Month: number;
  price2Months: number;
  price3Months: number;
}

const DEFAULT_PACKAGE_PRICING: PackagePricingConfig = {
  bkashNumber: '01944527151',
  nagadNumber: '01357092551',
  price1Month: 300,
  price2Months: 500,
  price3Months: 800,
};

interface FactoryUser {
  id: string;
  name: string;
  mobile: string;
  joinDateMs: number;
  packageName: string;
  expiresAtMs: number;
  freeAccess: boolean;
  isActive: boolean;
  updatedAtMs: number;
}

interface PaymentHistoryItem {
  id: string;
  userId: string;
  userName: string;
  userMobile: string;
  packageType: PackageId | 'admin';
  packageLabel: string;
  durationDays: number;
  amountTk: number;
  method: 'bkash' | 'nagad' | 'admin';
  senderNumber: string;
  trxId: string;
  status: 'approved' | 'pending' | 'rejected';
  createdAtMs: number;
}

type StoreItemMode = 'size' | 'total';

interface StoreItemTemplate {
  id: string;
  name: string;
  mode: StoreItemMode;
  defaultUnit: string;
  qtyLabel?: string;
}

interface UserTemplateSettings {
  sizes: string[];
  storeItems: StoreItemTemplate[];
  updatedAtMs: number;
}

const DEFAULT_SIZES_LIST: string[] = ['S', 'M', 'L', 'XL', 'XXL'];

const DEFAULT_STORE_ITEMS: StoreItemTemplate[] = [
  { id: 'carton', name: 'CARTON', mode: 'size', defaultUnit: 'PCS' },
  { id: 'poly_bag', name: 'POLY BAG', mode: 'size', defaultUnit: 'PCS' },
  {
    id: 'sticker',
    name: 'STICKER / CARTON STICKER',
    mode: 'size',
    defaultUnit: 'PCS',
  },
  {
    id: 'hang_tag',
    name: 'HANG TAG / PRICE TAG',
    mode: 'size',
    defaultUnit: 'PCS',
  },
  { id: 'tis
