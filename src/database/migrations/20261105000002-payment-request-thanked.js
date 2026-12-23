"use strict";

/**
 * Payment requests: when the person who asked said thank you after receiving the money.
 * Set once, so "Say thanks" can only be sent once per request.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (!columns.thankedAt) {
      await queryInterface.addColumn("PaymentRequests", "thankedAt", { type: Sequelize.DATE, allowNull: true });
    }
  },

  down: async (queryInterface) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (columns.thankedAt) await queryInterface.removeColumn("PaymentRequests", "thankedAt");
  },
};
