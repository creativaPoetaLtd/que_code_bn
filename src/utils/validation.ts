
export const validateEmail = (email: string): boolean => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
};

export const validatePassword = (password: string): boolean => {
    return /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d@#$%^&*()!]{8,}$/.test(password);
};

/**
 * A phone number with its country code: "+250 788 123 456", "250788123456".
 * Rwandan numbers (250) must be 250 + 7 + eight digits, which also refuses the
 * usual typing slips (2500788..., 250250788...). Other countries: 8-15 digits.
 */
export const validatePhone = (phone: string): boolean => {
    if (typeof phone !== "string" || !/^\+?[\d\s-]+$/.test(phone.trim())) return false;
    const digits = phone.replace(/\D/g, "");
    if (digits.startsWith("0")) return false; // a local number without its country code
    if (digits.startsWith("250")) return /^2507\d{8}$/.test(digits);
    return digits.length >= 8 && digits.length <= 15;
};